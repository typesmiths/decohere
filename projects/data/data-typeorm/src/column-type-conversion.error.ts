import { DataError } from "@decohere/data";

/**
 * A column whose type an entity changed couldn't be converted in place, most often because a value
 * in it has no cast to the new type. Nothing was changed: the conversion runs in one transaction.
 */
export class ColumnTypeConversionError extends DataError {
	public override readonly name = "ColumnTypeConversionError";

	public constructor(
		public readonly table: string,
		public readonly column: string,
		public readonly from: string,
		public readonly to: string,
		reason: string,
		options?: ErrorOptions,
	) {
		super(
			`Can't convert column ${table}.${column} from ${from} to ${to} in place: ${reason}. Change the rows, or the entity, then start again.`,
			options,
		);
	}
}
