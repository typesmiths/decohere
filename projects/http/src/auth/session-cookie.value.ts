import { createHash } from "node:crypto";

const HOST_PREFIX = "__Host-";
const COOKIE_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export type FormatSessionCookieOptions = {
	/** When `true` (HTTPS), adds the `__Host-` prefix and `Secure` attribute. */
	secure: boolean;
	/** Cookie `Max-Age` in seconds. Omitted for session-scoped cookies. */
	maxAgeSeconds?: number;
};

/**
 * Value object for a session cookie's name, header parsing, token hashing, and `Set-Cookie`
 * formatting. Enforces `HttpOnly`, `Path=/`, `SameSite=Lax`, plus `Secure` and `__Host-` on HTTPS.
 */
export class SessionCookie {
	public readonly baseName: string;

	public constructor(baseName = "session") {
		if (!COOKIE_NAME_PATTERN.test(baseName)) {
			throw new Error(`Invalid session cookie name: ${JSON.stringify(baseName)}`);
		}
		this.baseName = baseName;
	}

	/** SHA-256 hex digest of a raw session token, stored in the database instead of the token. */
	public static hashToken(token: string): string {
		return createHash("sha256").update(token).digest("hex");
	}

	/** The wire cookie name: `__Host-<name>` on HTTPS (unless already prefixed), `<name>` on HTTP. */
	public nameFor(secure: boolean): string {
		if (secure && !this.baseName.startsWith(HOST_PREFIX)) {
			return `${HOST_PREFIX}${this.baseName}`;
		}
		return this.baseName;
	}

	/** Read this cookie's raw token from an HTTP `Cookie` header, or `undefined` if absent/empty. */
	public readFrom(cookieHeader: string | undefined, secure: boolean): string | undefined {
		if (!cookieHeader) {
			return undefined;
		}
		const target = this.nameFor(secure);
		for (const part of cookieHeader.split(";")) {
			const eq = part.indexOf("=");
			if (eq === -1) {
				continue;
			}
			const name = part.slice(0, eq).trim();
			if (name !== target) {
				continue;
			}
			const value = part.slice(eq + 1).trim();
			return value.length > 0 ? value : undefined;
		}
		return undefined;
	}

	/** Format a `Set-Cookie` header value with `Path=/`, `HttpOnly`, `SameSite=Lax`, and `Secure` on HTTPS. */
	public formatSetCookie(token: string, options: FormatSessionCookieOptions): string {
		const parts = [`${this.nameFor(options.secure)}=${token}`, "Path=/", "HttpOnly"];
		if (options.secure) {
			parts.push("Secure");
		}
		parts.push("SameSite=Lax");
		if (options.maxAgeSeconds != null) {
			parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
		}
		return parts.join("; ");
	}

	/** Format a `Set-Cookie` header value that clears this cookie on sign-out. */
	public formatClearCookie(secure: boolean): string {
		return this.formatSetCookie("", { secure, maxAgeSeconds: 0 });
	}
}
