import { DataConfigurationError, type EntityClass } from "@decohere/data";
import type { MemoryEntity } from "./memory-entity.mapping.js";

/**
 * A data source's mapped classes, checked to fit together when the app is built, so a mistake
 * fails then rather than at the first query: every key, reference and child names something mapped.
 */
export class MemoryMappings {
	readonly #byType = new Map<EntityClass, MemoryEntity>();

	public constructor(entities: readonly MemoryEntity[]) {
		const byType = this.#byType;
		for (const entity of entities) {
			if (byType.has(entity.type)) {
				throw new DataConfigurationError(`${entity.name} is mapped twice`);
			}
			byType.set(entity.type, entity);
		}
		const mapped = (owner: MemoryEntity, prop: string, target: EntityClass) => {
			const found = byType.get(target);
			if (found == null) {
				throw new DataConfigurationError(
					`${owner.name}.${prop} points at ${target.name}, which isn't mapped: add it to entities`,
				);
			}
			return found;
		};
		for (const entity of entities) {
			const { name } = entity;
			const isReference = (prop: string) => entity.references.some((r) => r.prop === prop);
			if (entity.key.length === 0) {
				throw new DataConfigurationError(`${name} has no key`);
			}
			if (
				entity.generated &&
				(entity.key.length !== 1 || entity.key[0] !== entity.generated)
			) {
				throw new DataConfigurationError(
					`${name}.${entity.generated} is generated, so it must be the whole key`,
				);
			}
			for (const ref of entity.references) {
				if (entity.fields.includes(ref.prop)) {
					throw new DataConfigurationError(
						`${name}.${ref.prop} is both a field and a reference`,
					);
				}
				const target = mapped(entity, ref.prop, ref.target);
				if (target.key.length !== 1) {
					throw new DataConfigurationError(
						`${name}.${ref.prop} references ${target.name}, whose key is composite: a reference must point at a single key`,
					);
				}
			}
			for (const spec of entity.children) {
				const child = mapped(entity, spec.prop, spec.target);
				const parentRef = child.references.find((r) => r.prop === spec.parentRef);
				if (parentRef == null || parentRef.target !== entity.type) {
					throw new DataConfigurationError(
						`${name}.${spec.prop}: ${child.name}.${spec.parentRef} must be a reference to ${name}`,
					);
				}
			}
			for (const prop of entity.key) {
				if (!entity.fields.includes(prop) && !isReference(prop)) {
					throw new DataConfigurationError(`${name}'s key ${prop} isn't mapped`);
				}
			}
			for (const prop of entity.lazy ?? []) {
				if (
					!entity.fields.includes(prop) ||
					entity.key.includes(prop) ||
					prop === entity.version
				) {
					throw new DataConfigurationError(
						`${name}.${prop} is lazy, so it must be one of fields, and not the key or the version`,
					);
				}
			}
		}
	}

	/** Each mapped class's reference to `type`, with the class that holds it. */
	public referencesTo(
		type: EntityClass,
	): { child: MemoryEntity; ref: MemoryEntity["references"][number] }[] {
		return [...this.#byType.values()].flatMap((child) =>
			child.references.filter((ref) => ref.target === type).map((ref) => ({ child, ref })),
		);
	}

	/** The mapping of a class; throws for one that isn't mapped. */
	public get(type: EntityClass): MemoryEntity {
		const model = this.#byType.get(type);
		if (model == null) {
			throw new DataConfigurationError(
				`${type.name} isn't mapped: add mapEntity(${type.name}, …) to memory()'s entities`,
			);
		}
		return model;
	}
}
