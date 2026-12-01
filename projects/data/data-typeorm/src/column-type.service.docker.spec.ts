// A local database (synchronize on) whose entity changed a column's type while the table has rows.
// TypeORM's sync alone drops the column and adds it back, which fails on those rows; the start
// converts it in place first. Needs Docker: `pnpm test:docker`.
import "reflect-metadata";
import {
	ConfigurationServiceToken,
	type IConfigurationService,
} from "@decohere/core/configuration";
import { Builder } from "@decohere/core/hosting";
import type { Constructable } from "@decohere/core/reflection";
import { ServiceContainerBuilder } from "@decohere/crucible";
import {
	type ConnectionInfo,
	DatabaseConfig,
	DEFAULT_DATA_SOURCE,
	type IUnitOfWork,
} from "@decohere/data";
import {
	Column,
	Entity,
	JoinColumn,
	ManyToOne,
	PrimaryColumn,
	PrimaryGeneratedColumn,
} from "typeorm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type PostgresContainer,
	startPostgres,
} from "../../data-postgres/tests/postgres-container.js";
import { typeOrm } from "./index.js";

@Entity({ name: "tenant" })
class Tenant {
	@PrimaryColumn({ type: "varchar", length: 120 })
	public id!: string;

	@Column({ type: "text" })
	public name!: string;

	@Column({ type: "int" })
	public seats!: number;
}

@Entity({ name: "seat" })
class Seat {
	@PrimaryGeneratedColumn()
	public id!: number;

	@ManyToOne(() => Tenant, { nullable: false })
	@JoinColumn({ name: "tenant_id" })
	public tenant!: Tenant;
}

class StaticConfig implements IConfigurationService {
	public readonly dataSources = [];
	public constructor(private readonly connection: ConnectionInfo) {}
	public async get<T extends object>(type: Constructable<T> | string): Promise<T> {
		const config = new DatabaseConfig();
		if (type === DatabaseConfig) {
			config.dataSources = [this.connection];
		}
		return config as unknown as T;
	}
}

const TENANT_ID = "0b6f8f9e-3c1a-4d8e-9a57-2f0c3d4e5f60";

describe("synchronize when an entity's column changed type", () => {
	let postgres: PostgresContainer;

	beforeAll(async () => {
		postgres = await startPostgres();
	}, 120_000);

	afterAll(async () => {
		await postgres?.stop();
	});

	beforeEach(() => vi.stubEnv("NODE_ENV", "development"));
	afterEach(() => vi.unstubAllEnvs());

	async function start() {
		const app = await Builder.create(new ServiceContainerBuilder())
			.withServices((c) =>
				c.registerSingleton(
					ConfigurationServiceToken,
					new StaticConfig({
						name: "tenants",
						provider: "postgres",
						host: postgres.host,
						port: postgres.port,
						database: "postgres",
						username: "postgres",
						password: "postgres",
						synchronize: true,
						seed: false,
						bootstrap: false,
					}),
				),
			)
			.use(typeOrm({ entities: [Tenant, Seat] }))
			.build();
		await app.start({ port: 0, shutdownSignals: false, startRetry: false });
		return app;
	}

	it("converts the column in place and keeps every row", async () => {
		await postgres.superuser.query(`
			drop table if exists seat; drop table if exists tenant;
			create table tenant (id uuid primary key default gen_random_uuid(), name text not null, seats text not null);
			insert into tenant (id, name, seats) values ('${TENANT_ID}', 'Acme', '12');`);

		await using app = await start();

		await using scope = app.services.beginScope("a request");
		const tenants = await scope.resolve<IUnitOfWork>(DEFAULT_DATA_SOURCE).find(Tenant);
		expect(tenants).toEqual([
			Object.assign(new Tenant(), { id: TENANT_ID, name: "Acme", seats: 12 }),
		]);
		const { rows } = await postgres.superuser.query(
			`select column_name, data_type from information_schema.columns
			  where table_name = 'tenant' and column_name in ('id', 'seats') order by column_name`,
		);
		expect(rows).toEqual([
			{ column_name: "id", data_type: "character varying" },
			{ column_name: "seats", data_type: "integer" },
		]);
	});

	it("converts a key another table's foreign key points at, and the foreign key with it", async () => {
		await postgres.superuser.query(`
			drop table if exists seat; drop table if exists tenant;
			create table tenant (id uuid primary key, name text not null, seats int not null);
			create table seat (id serial primary key, tenant_id uuid not null references tenant(id));
			insert into tenant values ('${TENANT_ID}', 'Acme', 1);
			insert into seat (tenant_id) values ('${TENANT_ID}');`);

		await using _app = await start();

		const { rows } = await postgres.superuser.query(
			`select s.tenant_id, pg_typeof(s.tenant_id)::text as type from seat s join tenant t on t.id = s.tenant_id`,
		);
		expect(rows).toEqual([{ tenant_id: TENANT_ID, type: "character varying" }]);
		const { rows: keys } = await postgres.superuser.query(
			"select count(*)::int as n from pg_constraint where contype = 'f' and conrelid = 'seat'::regclass",
		);
		expect(keys).toEqual([{ n: 1 }]);
	});

	it("fails the start naming the table and column when a value can't be converted", async () => {
		await postgres.superuser.query(`
			drop table if exists seat; drop table if exists tenant;
			create table tenant (id varchar(120) primary key, name text not null, seats text not null);
			insert into tenant (id, name, seats) values ('t-1', 'Acme', 'twelve');`);

		await expect(start()).rejects.toThrow(/tenant.*seats.*integer/s);
		const { rows } = await postgres.superuser.query("select seats from tenant");
		expect(rows).toEqual([{ seats: "twelve" }]);
	});
});
