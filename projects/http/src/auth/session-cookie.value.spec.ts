import { describe, expect, it } from "vitest";
import { SessionCookie } from "./session-cookie.value.js";

describe("SessionCookie", () => {
	it("uses the bare name on HTTP and the __Host- prefix on HTTPS", () => {
		const cookie = new SessionCookie("session");
		expect(cookie.nameFor(false)).toBe("session");
		expect(cookie.nameFor(true)).toBe("__Host-session");
	});

	it("does not double-prefix a name that already starts with __Host-", () => {
		const cookie = new SessionCookie("__Host-session");
		expect(cookie.nameFor(true)).toBe("__Host-session");
		expect(cookie.nameFor(false)).toBe("__Host-session");
	});

	it("rejects invalid cookie names", () => {
		expect(() => new SessionCookie("")).toThrow(/Invalid session cookie name/);
		expect(() => new SessionCookie("bad;name")).toThrow(/Invalid session cookie name/);
	});

	it("reads the matching cookie and preserves = inside values", () => {
		const cookie = new SessionCookie("session");
		expect(cookie.readFrom("other=1; session=abc==; tail=2", false)).toBe("abc==");
		expect(cookie.readFrom("session=abc==", true)).toBeUndefined();
		expect(cookie.readFrom("__Host-session=abc==", true)).toBe("abc==");
		expect(cookie.readFrom("session=", false)).toBeUndefined();
		expect(cookie.readFrom(undefined, false)).toBeUndefined();
	});

	it("formats Set-Cookie with HttpOnly, Path=/, SameSite=Lax, and Secure on HTTPS", () => {
		const cookie = new SessionCookie("session");
		expect(cookie.formatSetCookie("tok-1", { secure: false, maxAgeSeconds: 3600 })).toBe(
			"session=tok-1; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600",
		);
		expect(cookie.formatSetCookie("tok-1", { secure: true, maxAgeSeconds: 3600 })).toBe(
			"__Host-session=tok-1; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600",
		);
		expect(cookie.formatClearCookie(true)).toBe(
			"__Host-session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
		);
	});

	it("hashes raw tokens deterministically with SHA-256 hex", () => {
		const hash = SessionCookie.hashToken("secret-token");
		expect(hash).toMatch(/^[0-9a-f]{64}$/);
		expect(SessionCookie.hashToken("secret-token")).toBe(hash);
		expect(SessionCookie.hashToken("other-token")).not.toBe(hash);
	});
});
