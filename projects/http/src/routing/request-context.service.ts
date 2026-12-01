import { AsyncLocalStorage } from "node:async_hooks";

/** What the app knows about the request it is serving now. */
export type RequestContext = {
	/** The request's `x-request-id`: the client's, or one generated for it. */
	readonly requestId: string;
	/** The authenticated principal's `sub`, once auth has checked the request. */
	principalId?: string;
};

/**
 * Keeps the request being served with the code that serves it, across everything that code awaits.
 *
 * Its functions are bound to it, so each can be passed on or taken off on its own
 * (`scribe.addContextSource(requestContext.getLogFields)`, `const { getCurrent } = requestContext`),
 * and each is the same function every time it's read.
 */
export class RequestContextService {
	private readonly storage = new AsyncLocalStorage<RequestContext>();

	/** Run `work`, and everything it awaits, inside `context`. */
	public readonly run = <T>(context: RequestContext, work: () => T): T =>
		this.storage.run(context, work);

	/**
	 * Run `work` outside the request, for work the request starts but doesn't wait for: a timer, an
	 * event handed to listeners, a background loop. Everything `work` starts, and everything it
	 * awaits, has no request context, so its log lines carry neither the request's id nor its
	 * principal. Outside a request it just runs `work`.
	 *
	 * @example
	 * requestContext.detach(() => setTimeout(() => reminders.send(order), 60_000));
	 */
	public readonly detach = <T>(work: () => T): T => this.storage.exit(work);

	/** The request being served by the code that calls this, or `undefined` outside one. */
	public readonly getCurrent = (): RequestContext | undefined => this.storage.getStore();

	/**
	 * Run each step of `stream` inside `context`. A stream's producer runs when its reader asks
	 * for the next item, after the handler has returned, so it would otherwise run outside the
	 * request.
	 */
	public readonly bindStream = <T>(
		context: RequestContext,
		stream: AsyncIterable<T>,
	): AsyncIterable<T> => {
		const storage = this.storage;
		return {
			[Symbol.asyncIterator]() {
				const iterator = stream[Symbol.asyncIterator]();
				return {
					next: (...args: [] | [unknown]) =>
						storage.run(context, () => iterator.next(...args)),
					return: (value?: unknown) =>
						storage.run(context, () =>
							iterator.return == null
								? Promise.resolve({ done: true as const, value: value as T })
								: iterator.return(value),
						),
					throw: (error?: unknown) =>
						storage.run(context, () =>
							iterator.throw == null ? Promise.reject(error) : iterator.throw(error),
						),
				};
			},
		};
	};

	/** The context as log fields, for `scribe.addContextSource`. */
	public readonly getLogFields = (): Record<string, unknown> | undefined => {
		const context = this.storage.getStore();
		if (context == null) {
			return undefined;
		}
		return context.principalId == null
			? { requestId: context.requestId }
			: { requestId: context.requestId, principalId: context.principalId };
	};
}

/** The one store every request's context lives in, shared by the router and scribe. */
export const requestContext = new RequestContextService();
