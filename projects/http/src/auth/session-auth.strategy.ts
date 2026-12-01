import type { ResolveRequest } from "@decohere/core/composition";
import type { LifetimeScope } from "@decohere/crucible";
import type { HttpRequest } from "../routing/http.types.js";
import { ForbiddenError, UnauthorizedError } from "../routing/http.types.js";
import type { Principal } from "./auth.types.js";
import { SessionCookie } from "./session-cookie.value.js";
import type { SessionStore } from "./session-store.contract.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type SessionAuthOptions = {
	/** Cookie base name (default `"session"`). On HTTPS, prefixed with `__Host-`. */
	cookie?: string;
	/** DI key or class resolving a {@link SessionStore} from the request's scope. */
	store: ResolveRequest<SessionStore>;
	/**
	 * Additional allowed `Origin` values for cookie-authenticated write requests
	 * (`POST`, `PUT`, `PATCH`, `DELETE`), beside the app's own origin.
	 */
	origins?: readonly string[];
	/**
	 * Override HTTPS detection for cookie prefix (`__Host-`) and `Secure` attribute.
	 * By default inferred from `x-forwarded-proto` or `request.protocol`.
	 */
	secure?: boolean;
	/** Clock passed to `SessionStore.find(tokenHash, now)`. Defaults to `() => new Date()`. */
	now?: () => Date;
};

/**
 * Authenticates a request from an `HttpOnly` session cookie checked against a {@link SessionStore}
 * resolved from the request's {@link LifetimeScope}. Refuses cross-site writes via `Origin` checks
 * and writes a renewed `Set-Cookie` header whenever the store returns `renewedToken`.
 */
export class SessionAuthStrategy {
	public readonly cookie: SessionCookie;
	private readonly storeKey: ResolveRequest<SessionStore>;
	private readonly configuredOrigins: ReadonlySet<string>;
	private readonly secureOverride?: boolean;
	private readonly now: () => Date;

	public constructor(options: SessionAuthOptions) {
		this.cookie = new SessionCookie(options.cookie ?? "session");
		this.storeKey = options.store;
		this.secureOverride = options.secure;
		this.now = options.now ?? (() => new Date());

		const origins = new Set<string>();
		for (const origin of options.origins ?? []) {
			const normalized = normalizeOrigin(origin);
			if (normalized == null) {
				throw new Error(`Invalid session auth origin: ${JSON.stringify(origin)}`);
			}
			origins.add(normalized);
		}
		this.configuredOrigins = origins;
	}

	public async verifyRequest(request: HttpRequest, scope: LifetimeScope): Promise<Principal> {
		const secure = this.isSecure(request);
		const rawToken = this.cookie.readFrom(request.headers.cookie, secure);
		if (rawToken == null) {
			throw new UnauthorizedError("Missing session cookie");
		}

		if (isWriteMethod(request.method)) {
			this.assertAllowedOrigin(request, secure);
		}

		const tokenHash = SessionCookie.hashToken(rawToken);
		const store = scope.resolve<SessionStore>(this.storeKey);
		const result = await store.find(tokenHash, this.now());
		if (result == null) {
			throw new UnauthorizedError("Invalid or expired session");
		}

		if (result.renewedToken != null) {
			const header = this.cookie.formatSetCookie(result.renewedToken, {
				secure,
				maxAgeSeconds: result.maxAgeSeconds,
			});
			appendResponseHeader(request, "set-cookie", header);
		}

		return result.principal;
	}

	private isSecure(request: HttpRequest): boolean {
		if (this.secureOverride != null) {
			return this.secureOverride;
		}
		const forwarded = firstHeaderValue(request.headers["x-forwarded-proto"])?.toLowerCase();
		if (forwarded != null) {
			return forwarded === "https";
		}
		return request.protocol === "https";
	}

	private assertAllowedOrigin(request: HttpRequest, secure: boolean): void {
		const rawOrigin = request.headers.origin;
		if (!rawOrigin) {
			throw new ForbiddenError("Missing Origin header");
		}
		const origin = normalizeOrigin(rawOrigin);
		if (origin == null) {
			throw new ForbiddenError("Invalid Origin header");
		}

		const allowed = new Set(this.configuredOrigins);
		const ownOrigin = this.ownOrigin(request, secure);
		if (ownOrigin != null) {
			allowed.add(ownOrigin);
		}

		if (!allowed.has(origin)) {
			throw new ForbiddenError("Cross-origin write forbidden");
		}
	}

	private ownOrigin(request: HttpRequest, secure: boolean): string | undefined {
		const host = firstHeaderValue(request.headers["x-forwarded-host"]) ?? request.headers.host;
		if (!host) {
			return undefined;
		}
		const proto = secure ? "https" : "http";
		return normalizeOrigin(`${proto}://${host}`);
	}
}

function isWriteMethod(method: string | undefined): boolean {
	return !SAFE_METHODS.has((method ?? "GET").toUpperCase());
}

function firstHeaderValue(value: string | undefined): string | undefined {
	if (!value) {
		return undefined;
	}
	const first = value.split(",")[0]?.trim();
	return first && first.length > 0 ? first : undefined;
}

function normalizeOrigin(raw: string): string | undefined {
	try {
		const parsed = new URL(raw.trim());
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return undefined;
		}
		return parsed.origin;
	} catch {
		return undefined;
	}
}

function appendResponseHeader(request: HttpRequest, name: string, value: string): void {
	const existing = request.responseHeaders[name];
	if (existing == null) {
		request.responseHeaders[name] = value;
	} else if (Array.isArray(existing)) {
		existing.push(value);
	} else {
		request.responseHeaders[name] = [existing, value];
	}
}
