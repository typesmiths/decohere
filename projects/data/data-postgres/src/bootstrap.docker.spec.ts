import type { ConnectionInfo } from "@decohere/data";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootstrapDataSources } from "./bootstrap.js";
import { type PostgresContainer, startPostgres } from "../tests/postgres-container.js";

/**
 * Several processes booting against one dev server at the same moment, as dev servers in several
 * worktrees do when one save reloads them all. Needs Docker: runs under `pnpm test:docker`.
 */

const BOOTSTRAP_USER = "decohere_bootstrap";
const PROCESSES = 6;
const ROUNDS = 5;

describe("bootstrapDataSources from several processes at once", () => {
	let postgres: PostgresContainer;

	beforeAll(async () => {
		postgres = await startPostgres({ trust: true });
		await postgres.superuser.query(
			`CREATE ROLE ${BOOTSTRAP_USER} LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS`,
		);
	}, 120_000);

	afterAll(async () => {
		await postgres?.stop();
	});

	function dataSources(round: number): ConnectionInfo[] {
		return ["orders", "billing"].map((schema) => ({
			name: schema,
			provider: "postgres",
			host: postgres.host,
			port: postgres.port,
			database: `tenant_${round}`,
			username: `tenant_${round}_app`,
			auth: "trust",
			schema,
			synchronize: true,
			seed: false,
			bootstrap: true,
			adminUser: BOOTSTRAP_USER,
			migrateUsername: `tenant_${round}_migrate`,
		}));
	}

	it("lets every process finish, each finding what the others made", async () => {
		for (let round = 0; round < ROUNDS; round++) {
			const processes = Array.from({ length: PROCESSES }, () =>
				bootstrapDataSources(dataSources(round), {
					applicationName: "bootstrap-race.it",
					nodeEnv: "development",
				}),
			);

			const failures = (await Promise.allSettled(processes))
				.filter((result) => result.status === "rejected")
				.map((result) => String(result.reason));
			expect(failures).toEqual([]);
		}

		const { rows } = await postgres.superuser.query(
			"SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'tenant\\_%'",
		);
		expect(rows[0]?.n).toBe(ROUNDS);
	}, 120_000);
});
