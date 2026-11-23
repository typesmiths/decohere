import type { EntityClass, Row } from "@decohere/data";

/** One transaction: its writes, kept apart until commit, and the row locks it holds. */
export class MemoryTransaction {
	/** Per class, by key: the row as this transaction wrote it, or null where it deleted one. */
	public readonly writes = new Map<EntityClass, Map<string, Row | null>>();
	public readonly held: { type: EntityClass; key: string }[] = [];
	/** The transactions holding locks this one waits for. */
	public waitingFor = new Set<MemoryTransaction>();
	/** The error that aborted it: after a failed statement, as in Postgres, it only rolls back. */
	public aborted: unknown;
	public finished = false;
	public readonly done: Promise<void>;
	private settle!: () => void;

	public constructor() {
		this.done = new Promise((resolve) => {
			this.settle = resolve;
		});
	}

	public finish() {
		this.finished = true;
		this.settle();
	}
}
