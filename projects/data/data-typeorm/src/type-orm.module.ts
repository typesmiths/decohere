import {
	type ConnectionInfo,
	type DatabaseConfig,
	DataConfigurationError,
	dataSources,
	type Dialect,
	type MigrationTarget,
	MigrationTargetToken,
	type Provider,
	type SchemaDiff,
	type StartingDataSource,
	TrackingUnitOfWork,
} from "@decohere/data";
import {
	DependencyUnavailableError,
	type IReadinessCheck,
	ReadinessCheckToken,
} from "@decohere/core/hosting";
import type { ContainerBuilder, LifetimeScope } from "@decohere/crucible";
import { memoize } from "@decohere/core/caching";
import type { DataSource, Logger } from "typeorm";
import { ColumnTypeService } from "./column-type.service.js";
import { DataSourceFactory } from "./data-source.factory.js";
import type { ModuleConfig } from "./database-options.js";
import { typeOrmDataSourceToken } from "./inject-data-source.js";
import { TypeOrmScribeLogger } from "./typeorm-scribe.logger.js";
import { TypeOrmRowStore } from "./type-orm.row-store.js";

export type TypeOrmModuleOptions = {
	applicationName: string;
	databaseConfig: DatabaseConfig;
	moduleConfigurations: ModuleConfig[];
	containerBuilder: ContainerBuilder;
};

/** A data source the module registered: its container key, and what the app does with it on start. */
export type OpenedDataSource = { name: string | symbol; starting: StartingDataSource };

/** What {@link TypeOrmModule.configure} registered, and how to bring it all up. */
export type ConfiguredDataSources = {
	sources: OpenedDataSource[];
	/** Bootstrap, then connect each data source: `dataSources.open`. */
	open(): Promise<void>;
};

export class TypeOrmModule {
	/**
	 * Checks the config and registers a DataSource per module, without connecting: the app's start
	 * step connects (`open`), and is retried while the database is down.
	 */
	public async configure(options: TypeOrmModuleOptions): Promise<ConfiguredDataSources> {
		const { moduleConfigurations, databaseConfig, containerBuilder, applicationName } =
			options;

		const modules = dataSources.resolve(databaseConfig, moduleConfigurations);
		const bootstrap = moduleConfigurations.find((m) => m.database)?.database?.bootstrap;
		dataSources.check(
			modules.map((m) => m.connectionInfo),
			{ bootstrap },
		);
		const sources: OpenedDataSource[] = [];
		const open = () =>
			dataSources.open(
				sources.map((s) => s.starting),
				{ applicationName, bootstrap },
			);

		for (const { name, connectionInfo, module } of modules) {
			const logger = this.getLoggerFor(name, connectionInfo.dialect);
			const dataSource = this.register(
				applicationName,
				name,
				module,
				connectionInfo,
				containerBuilder,
				logger,
			);
			const migrations = migrationTarget(
				applicationName,
				connectionInfo,
				module,
				logger,
				open,
			);
			if (migrations != null) {
				containerBuilder.registerSingleton(MigrationTargetToken, migrations);
			}
			sources.push({
				name,
				starting: {
					connection: connectionInfo,
					migrations,
					connect: async () => {
						if (!dataSource.isInitialized) {
							await dataSource.initialize();
						}
					},
					synchronize: async () => {
						await new ColumnTypeService(dataSource).convert();
						await dataSource.synchronize();
					},
					seed: async () => module.seed?.(dataSource),
				},
			});
		}
		return { sources, open };
	}

	private register(
		applicationName: string,
		name: string | symbol,
		moduleConfig: ModuleConfig,
		connectionInfo: ConnectionInfo,
		builder: ContainerBuilder,
		logger: Logger,
	) {
		const { entities, repositories, outbox, settings, dataSourceOptions } = moduleConfig;
		const dataSource = DataSourceFactory.create(
			{
				entities,
				applicationName,
				...connectionInfo,
			},
			logger,
			dataSourceOptions,
		);

		const unitOfWork = (scope: LifetimeScope) => {
			if (!dataSource.isInitialized) {
				throw new DependencyUnavailableError(
					`data source "${String(name)}"`,
					"not connected yet",
				);
			}
			return new TrackingUnitOfWork(new TypeOrmRowStore(dataSource), {
				outbox,
				settings: settings == null ? undefined : scope.resolve(settings),
			});
		};
		builder.registerRequestScoped(name, unitOfWork);
		builder.registerSingleton(typeOrmDataSourceToken(name), dataSource);
		builder.registerSingleton(
			ReadinessCheckToken,
			createTypeOrmReadinessCheck(name, dataSource),
		);

		for (const repo of repositories ?? []) {
			builder.registerRequestScoped(repo);
		}

		return dataSource;
	}

	@memoize()
	private getLoggerFor(name: string | symbol, dialectOrProvider: Dialect | Provider) {
		return new TypeOrmScribeLogger(name.toString(), dialectOrProvider);
	}
}

function migrationTarget(
	applicationName: string,
	connection: ConnectionInfo,
	module: ModuleConfig,
	logger: Logger,
	open: () => Promise<void>,
): MigrationTarget | undefined {
	if (module.database == null) {
		return undefined;
	}
	return {
		dataSource: connection.name,
		source: { connection, migrations: module.migrations ?? [], applicationName },
		migrator: module.database.migrator,
		open,
		diff: () => diff(applicationName, connection, module, logger),
	};
}

/**
 * TypeORM's schema diff, connected as the migrate role, so it sees only its own schema. TypeORM
 * never proposes dropping a table it doesn't map, so the history table is safe.
 */
async function diff(
	applicationName: string,
	connection: ConnectionInfo,
	module: ModuleConfig,
	logger: Logger,
): Promise<SchemaDiff> {
	const dataSource = DataSourceFactory.create(
		{
			...connection,
			username: connection.migrateUsername || connection.username,
			password: connection.migrateUsername ? connection.migratePassword : connection.password,
			entities: module.entities,
			applicationName,
		},
		logger,
	);
	await dataSource.initialize();
	try {
		const log = await dataSource.driver.createSchemaBuilder().log();
		return {
			up: log.upQueries.map(statement),
			down: log.downQueries.reverse().map(statement),
		};
	} finally {
		await dataSource.destroy();
	}
}

function createTypeOrmReadinessCheck(
	name: string | symbol,
	dataSource: DataSource,
): IReadinessCheck {
	return {
		name: `typeorm:${String(name)}`,
		async check() {
			if (!dataSource.isInitialized) {
				throw new Error("not connected yet");
			}
			await dataSource.query("SELECT 1");
		},
	};
}

/** A migration holds plain SQL; TypeORM passes values separately only for its own metadata table (views). */
function statement(query: { query: string; parameters?: unknown[] }): string {
	if (query.parameters != null && query.parameters.length > 0) {
		throw new DataConfigurationError(
			`TypeORM's schema diff has a statement with parameters, which a migration can't hold: ${query.query}`,
		);
	}
	return query.query;
}
