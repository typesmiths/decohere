import type { Principal } from "./auth.types.js";

/** Result of looking up a session cookie token in the app's session store. */
export type SessionLookupResult = {
	principal: Principal;
	/** When set, `auth()` writes a `Set-Cookie` header with this new token on the response. */
	renewedToken?: string;
	/** Cookie `Max-Age` in seconds when `renewedToken` is set. */
	maxAgeSeconds?: number;
};

/**
 * Port an app implements for server-side session authentication.
 *
 * Register an implementation in DI (typically request-scoped so it can use the request's unit of
 * work) and pass its token or class to `auth(abilities, { session: { store } })`.
 */
export interface SessionStore {
	find(tokenHash: string, now: Date): Promise<SessionLookupResult | null>;
}

export const SessionStoreToken = Symbol("SessionStore");
