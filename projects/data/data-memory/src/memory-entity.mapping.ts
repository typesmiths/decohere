import {
	type ChildKeys,
	type ChildrenModel,
	type EntityClass,
	type EntityModel,
	type FieldKeys,
	type ReferenceModel,
} from "@decohere/data";

/** A reference to another mapped class, stored as that class's key. */
export type MemoryReference<T> = {
	prop: FieldKeys<T>;
	target: EntityClass;
	/** Whether it may be empty. Defaults to false: a row can't be written without it. */
	nullable?: boolean;
	/** `"cascade"`: deleting the referenced row deletes this one, like `ON DELETE CASCADE`. Otherwise the delete fails while this row references it. */
	onDelete?: "cascade";
};

/** A child collection: the rows of `target` whose `parentRef` references this one. */
export type MemoryChildren<T> = {
	prop: ChildKeys<T>;
	target: EntityClass;
	/** The child's reference to its parent. */
	parentRef: string;
	/** The order children load in. Defaults to the child's key, ascending. */
	orderBy?: Record<string, "asc" | "desc">;
};

export type MemoryEntityOptions<T> = {
	/** The properties making the key: fields or references. Defaults to `["id"]`. */
	key?: FieldKeys<T>[];
	/** The properties stored as values. Key fields, the version and the generated key may be left out. */
	fields: FieldKeys<T>[];
	references?: MemoryReference<T>[];
	children?: MemoryChildren<T>[];
	/** A number checked and incremented on every update. */
	version?: FieldKeys<T>;
	/** A key field the store numbers 1, 2, 3… when an insert leaves it empty, like a serial column. */
	generated?: FieldKeys<T>;
	/** Fields loaded only when a query asks for them (`load`), like TypeORM's `select: false` or MikroORM's `lazy`. Listed in `fields` too. */
	lazy?: FieldKeys<T>[];
};

/** One class's mapping: what {@link mapEntity} makes, or a model read from another provider's mapping. */
export type MemoryEntity = EntityModel;

/**
 * Map a class for the memory provider, written out: which properties are stored, which reference
 * another class, and which hold children. For classes an ORM already maps, `memory()` takes that
 * mapping instead (an `EntityMapping`, such as `TypeOrmMapping`).
 */
export function mapEntity<T extends object>(
	type: EntityClass<T>,
	options: MemoryEntityOptions<T>,
): MemoryEntity {
	const key: string[] = options.key ?? ["id"];
	const references = (options.references ?? []).map((r): ReferenceModel => ({
		prop: r.prop,
		target: r.target,
		nullable: r.nullable ?? false,
		onDelete: r.onDelete,
	}));
	const isReference = (prop: string) => references.some((r) => r.prop === prop);
	const fields = new Set<string>(options.fields);
	for (const prop of key) {
		if (!isReference(prop)) {
			fields.add(prop);
		}
	}
	if (options.version) {
		fields.add(options.version);
	}
	if (options.generated) {
		fields.add(options.generated);
	}
	return {
		type,
		name: type.name,
		key,
		fields: [...fields],
		references,
		children: (options.children ?? []).map((c): ChildrenModel => ({
			prop: c.prop,
			target: c.target,
			parentRef: c.parentRef,
			orderBy: c.orderBy,
		})),
		version: options.version,
		generated: options.generated,
		lazy: options.lazy ?? [],
	};
}
