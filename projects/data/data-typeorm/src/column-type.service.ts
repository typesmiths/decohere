import type { DataSource, QueryRunner, Table } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata.js";
import { TableColumn } from "typeorm/schema-builder/table/TableColumn.js";
import { TableUtils } from "typeorm/schema-builder/util/TableUtils.js";
import { ColumnTypeConversionError } from "./column-type-conversion.error.js";

/** A column an entity changed the type of, as the table has it and as the entity wants it. */
type TypeChange = { table: Table; from: TableColumn; to: TableColumn };

/**
 * Converts, in place, the Postgres columns whose type an entity changed, before `synchronize`.
 *
 * TypeORM's schema sync can't change a column's type: it drops the column and adds it again, which
 * fails on a table with rows (and would lose them). This casts each such column to its new type
 * with `ALTER COLUMN … TYPE … USING`, in one transaction, so synchronize then finds only the rest
 * to change. Only synchronize runs it: deployed databases change through migrations.
 */
export class ColumnTypeService {
	public constructor(private readonly dataSource: DataSource) {}

	/** @throws ColumnTypeConversionError when a value doesn't cast; nothing is changed then. */
	public async convert(): Promise<void> {
		if (this.dataSource.options.type !== "postgres") {
			return;
		}
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			const changes = await this.findTypeChanges(queryRunner);
			if (changes.length === 0) {
				return;
			}
			await queryRunner.startTransaction();
			try {
				for (const change of changes) {
					await this.dropForeignKeys(queryRunner, change);
				}
				for (const change of changes) {
					await this.alter(queryRunner, change);
				}
				await queryRunner.commitTransaction();
			} catch (error) {
				await queryRunner.rollbackTransaction();
				throw error;
			}
		} finally {
			await queryRunner.release();
		}
	}

	private async findTypeChanges(queryRunner: QueryRunner): Promise<TypeChange[]> {
		const changes: TypeChange[] = [];
		for (const metadata of this.dataSource.entityMetadatas) {
			if (metadata.tableType === "view") {
				continue;
			}
			const table = await queryRunner.getTable(metadata.tablePath);
			if (table == null) {
				continue;
			}
			for (const column of metadata.columns) {
				const from = table.findColumnByName(column.databaseName);
				if (from == null) {
					continue;
				}
				const to = this.tableColumn(column);
				if (this.typeDiffers(from, to)) {
					changes.push({ table, from, to });
				}
			}
		}
		return changes;
	}

	/** The column as TypeORM would create it from the entity. */
	private tableColumn(column: ColumnMetadata): TableColumn {
		return new TableColumn(
			TableUtils.createTableColumnOptions(column, this.dataSource.driver),
		);
	}

	/** What makes TypeORM's Postgres sync drop and re-add a column, rather than alter it. */
	private typeDiffers(from: TableColumn, to: TableColumn): boolean {
		if (from.generatedType != null || to.generatedType != null) {
			return false;
		}
		return from.type !== to.type || from.length !== to.length || from.isArray !== to.isArray;
	}

	/**
	 * Drop the foreign keys from or to a column whose type changes: Postgres won't change a key's
	 * type while a foreign key ties it to a column of the old type. Synchronize adds them back.
	 */
	private async dropForeignKeys(queryRunner: QueryRunner, { table, from }: TypeChange) {
		const rows: { tableName: string; name: string }[] = await queryRunner.query(
			`SELECT c.conrelid::regclass::text AS "tableName", c.conname AS name
			   FROM pg_constraint c
			  WHERE c.contype = 'f'
			    AND ((c.conrelid = $1::regclass AND EXISTS (SELECT 1 FROM pg_attribute a
			          WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) AND a.attname = $2))
			      OR (c.confrelid = $1::regclass AND EXISTS (SELECT 1 FROM pg_attribute a
			          WHERE a.attrelid = c.confrelid AND a.attnum = ANY (c.confkey) AND a.attname = $2)))`,
			[this.path(table), from.name],
		);
		for (const { tableName, name } of rows) {
			await queryRunner.query(
				`ALTER TABLE ${tableName} DROP CONSTRAINT IF EXISTS ${this.dataSource.driver.escape(name)}`,
			);
		}
	}

	/** The table's name, quoted, with its schema when it has one. */
	private path(table: Table): string {
		return table.name
			.split(".")
			.map((part) => this.dataSource.driver.escape(part))
			.join(".");
	}

	private async alter(
		queryRunner: QueryRunner,
		{ table, from, to }: TypeChange,
	): Promise<void> {
		const driver = this.dataSource.driver;
		const path = this.path(table);
		const column = driver.escape(from.name);
		const fromType = driver.createFullType(from);
		const toType = driver.createFullType(to);
		try {
			// A default of the old type may not cast; synchronize sets the entity's default again.
			await queryRunner.query(`ALTER TABLE ${path} ALTER COLUMN ${column} DROP DEFAULT`);
			await queryRunner.query(
				`ALTER TABLE ${path} ALTER COLUMN ${column} TYPE ${toType} USING ${column}::${toType}`,
			);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new ColumnTypeConversionError(table.name, from.name, fromType, toType, reason, {
				cause: error,
			});
		}
	}
}
