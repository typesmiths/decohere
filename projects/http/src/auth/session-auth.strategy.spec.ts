import type { IConfigurationService } from "@decohere/core/configuration";
import { ConfigurationServiceToken } from "@decohere/core/configuration";
import { type App, Builder } from "@decohere/core/hosting";
import type { Constructable } from "@decohere/core/reflection";
import { ServiceContainerBuilder } from "@decohere/crucible";
import { inject, injectable } from "@decohere/crucible/decorators";
import { FastifyProvider } from "@decohere/http-fastify";
import { scribe } from "@decohere/scribe";
import { CaptureAdapter } from "@decohere/scribe/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { http } from "../http/http.plugin.js";
import {
	AllowAnonymous,
	Authorize,
	Controller,
	CurrentUser,
	Delete,
	Get,
	Patch,
	Post,
	Put,
} from "../routing/index.js";
import { HttpError } from "../routing/http.types.js";
import { startTestApp } from "../testing/index.js";
import { defineAbilitiesFor } from "./ability.js";
import { AuthConfig } from "./auth.config.js";
import { auth } from "./auth.plugin.js";
import type { Principal } from "./auth.types.js";
import { SessionCookie } from "./session-cookie.value.js";
import {
	type SessionLookupResult,
	type SessionStore,
	SessionStoreToken,
} from "./session-store.contract.js";
import { TokenService } from "./token-service.js";
import { TokenServiceToken } from "../const.js";

const log = scribe.logger("ClubController");

class StaticAuthConfigService implements IConfigurationService {
	public constructor(private readonly authConfig: AuthConfig = new AuthConfig()) {}
	public get dataSources() {
		return [];
	}
	public async get<T extends object>(type: Constructable<T> | string): Promise<T> {
		if (Object.is(type, AuthConfig)) {
			return this.authConfig as unknown as T;
		}
		return {} as T;
	}
}

type StoredSession = {
	principal: Principal;
	currentHash: string;
	previousHash?: string;
	previousValidUntil?: Date;
	renewAfter?: Date;
	nextToken?: string;
	maxAgeSeconds?: number;
};

class InMemorySessionTable {
	public readonly rows = new Map<string, StoredSession>();
	public findCalls = 0;

	public add(
		rawToken: string,
		principal: Principal,
		options?: { renewAfter?: Date; nextToken?: string; maxAgeSeconds?: number },
	): void {
		const hash = SessionCookie.hashToken(rawToken);
		this.rows.set(hash, {
			principal,
			currentHash: hash,
			...options,
		});
	}

	public revokeAll(): void {
		this.rows.clear();
	}
}

const SessionTableToken = Symbol("SessionTable");

@injectable()
class RequestMarker {
	public readonly id = Math.random().toString(36).slice(2);
}

@injectable()
class StandInSessionStore implements SessionStore {
	public constructor(
		@inject(SessionTableToken) private readonly table: InMemorySessionTable,
		@inject(RequestMarker) public readonly marker: RequestMarker,
	) {}

	public async find(tokenHash: string, now: Date): Promise<SessionLookupResult | null> {
		this.table.findCalls += 1;

		const current = this.table.rows.get(tokenHash);
		if (current != null) {
			if (
				current.renewAfter != null &&
				now >= current.renewAfter &&
				current.nextToken != null
			) {
				const newToken = current.nextToken;
				const newHash = SessionCookie.hashToken(newToken);
				const graceEnd = new Date(now.getTime() + 10 * 60 * 1000);
				this.table.rows.delete(tokenHash);
				const rotated: StoredSession = {
					principal: current.principal,
					currentHash: newHash,
					previousHash: tokenHash,
					previousValidUntil: graceEnd,
					maxAgeSeconds: current.maxAgeSeconds,
				};
				this.table.rows.set(newHash, rotated);
				return {
					principal: rotated.principal,
					renewedToken: newToken,
					maxAgeSeconds: rotated.maxAgeSeconds,
				};
			}
			return { principal: current.principal };
		}

		for (const row of this.table.rows.values()) {
			if (
				row.previousHash === tokenHash &&
				row.previousValidUntil != null &&
				now <= row.previousValidUntil
			) {
				return { principal: row.principal };
			}
		}

		return null;
	}
}

@Controller({ prefix: "/club" })
class ClubController {
	public static writeCalls = 0;

	@AllowAnonymous()
	@Get("/public")
	public publicRoute() {
		return { ok: true };
	}

	@Authorize("read", "Member")
	@Get("/members")
	public list(@CurrentUser() user: Principal) {
		log.info("listed members");
		return { sub: user.sub };
	}

	@Authorize("write", "Member")
	@Post("/members")
	public create(@CurrentUser() user: Principal) {
		ClubController.writeCalls += 1;
		return { createdBy: user.sub };
	}

	@Authorize("write", "Member")
	@Put("/members/1")
	public replace(@CurrentUser() user: Principal) {
		ClubController.writeCalls += 1;
		return { replacedBy: user.sub };
	}

	@Authorize("write", "Member")
	@Patch("/members/1")
	public update(@CurrentUser() user: Principal) {
		ClubController.writeCalls += 1;
		return { updatedBy: user.sub };
	}

	@Authorize("write", "Member")
	@Delete("/members/1")
	public remove(@CurrentUser() user: Principal) {
		ClubController.writeCalls += 1;
		return { deletedBy: user.sub };
	}

	@Authorize("read", "Member")
	@Get("/boom")
	public boom() {
		throw new HttpError("domain problem", 422);
	}
}

describe("session cookie authentication", () => {
	let app: App;
	let table: InMemorySessionTable;
	let capture: CaptureAdapter;
	let currentNow: Date;
	let baseUrl: string;

	beforeEach(() => {
		table = new InMemorySessionTable();
		capture = new CaptureAdapter();
		scribe.configure({ adapter: capture, options: { logLevel: "info" } });
		currentNow = new Date("2026-12-01T10:00:00Z");
		ClubController.writeCalls = 0;
	});

	afterEach(async () => {
		await app?.dispose();
	});

	async function startApp(options?: {
		authConfig?: AuthConfig;
		origins?: string[];
		cookie?: string;
	}): Promise<void> {
		app = await Builder.create(new ServiceContainerBuilder())
			.withServices((services) => {
				services.registerSingleton(
					ConfigurationServiceToken,
					new StaticAuthConfigService(options?.authConfig),
				);
				services.registerSingleton(SessionTableToken, table);
				services.registerRequestScoped(RequestMarker);
				services.registerRequestScoped(SessionStoreToken, StandInSessionStore);
			})
			.use(http(FastifyProvider, { accessLog: false, controllers: [ClubController] }))
			.use(
				auth(defineAbilitiesFor, {
					session: {
						cookie: options?.cookie ?? "session",
						store: SessionStoreToken,
						origins: options?.origins,
						now: () => currentNow,
					},
				}),
			)
			.build();
		baseUrl = (await startTestApp(app)).baseUrl;
	}

	it("authenticates @Authorize routes from the session cookie, logs principalId, and returns 401 once ended", async () => {
		await startApp();
		table.add("raw-token-1", { sub: "member-42", scopes: ["read:Member"] });

		// Anonymous route works without a cookie
		const pub = await fetch(`${baseUrl}/club/public`);
		expect(pub.status).toBe(200);

		// Missing cookie → 401
		const noCookie = await fetch(`${baseUrl}/club/members`);
		expect(noCookie.status).toBe(401);

		// Valid cookie → 200, principal injected, principalId in logs
		const ok = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=raw-token-1" },
		});
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ sub: "member-42" });
		const logLine = capture.entries.find((entry) => entry.msg === "listed members");
		expect(logLine?.fields).toMatchObject({ principalId: "member-42" });

		// Lacking ability → 403
		const denied = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: { cookie: "session=raw-token-1", origin: baseUrl },
		});
		expect(denied.status).toBe(403);

		// Ending the session signs the user out on the very next request
		table.revokeAll();
		const ended = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=raw-token-1" },
		});
		expect(ended.status).toBe(401);
	});

	it("renews a session with Set-Cookie, keeps the old token during the grace period, and rejects it after", async () => {
		await startApp();
		table.add(
			"tok-old",
			{ sub: "member-7", scopes: ["read:Member"] },
			{
				renewAfter: new Date("2026-12-01T10:00:00Z"),
				nextToken: "tok-new",
				maxAgeSeconds: 86_400,
			},
		);

		// First call triggers renewal and returns Set-Cookie with the new token
		const renewed = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-old" },
		});
		expect(renewed.status).toBe(200);
		expect(renewed.headers.get("set-cookie")).toBe(
			"session=tok-new; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400",
		);

		// Old token still works within the 10-minute grace period
		currentNow = new Date("2026-12-01T10:05:00Z");
		const inGrace = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-old" },
		});
		expect(inGrace.status).toBe(200);

		// New token works too
		const withNew = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-new" },
		});
		expect(withNew.status).toBe(200);

		// Old token fails after the grace period
		currentNow = new Date("2026-12-01T10:11:00Z");
		const expired = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-old" },
		});
		expect(expired.status).toBe(401);
	});

	it("still sends the renewed Set-Cookie when the route throws an error after authentication", async () => {
		await startApp();
		table.add(
			"tok-err-old",
			{ sub: "member-9", scopes: ["read:Member"] },
			{
				renewAfter: new Date("2026-12-01T10:00:00Z"),
				nextToken: "tok-err-new",
				maxAgeSeconds: 3600,
			},
		);

		const response = await fetch(`${baseUrl}/club/boom`, {
			headers: { cookie: "session=tok-err-old" },
		});
		expect(response.status).toBe(422);
		expect(response.headers.get("set-cookie")).toBe(
			"session=tok-err-new; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600",
		);
	});

	it("uses __Host- prefix and Secure attribute when behind HTTPS", async () => {
		await startApp();
		table.add(
			"tok-https-old",
			{ sub: "member-1", scopes: ["read:Member"] },
			{
				renewAfter: new Date("2026-12-01T10:00:00Z"),
				nextToken: "tok-https-new",
				maxAgeSeconds: 7200,
			},
		);

		// Plain unprefixed cookie is rejected over HTTPS
		const plain = await fetch(`${baseUrl}/club/members`, {
			headers: {
				"x-forwarded-proto": "https",
				cookie: "session=tok-https-old",
			},
		});
		expect(plain.status).toBe(401);

		// __Host- prefixed cookie succeeds and renews with __Host- + Secure
		const secure = await fetch(`${baseUrl}/club/members`, {
			headers: {
				"x-forwarded-proto": "https",
				cookie: "__Host-session=tok-https-old",
			},
		});
		expect(secure.status).toBe(200);
		expect(secure.headers.get("set-cookie")).toBe(
			"__Host-session=tok-https-new; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=7200",
		);
	});

	it("refuses cross-site writes with a session cookie, allows same-origin and configured origins, and leaves GET unaffected", async () => {
		const authConfig = new AuthConfig();
		authConfig.session = { origins: ["https://app.club.example"] };
		await startApp({ authConfig });
		table.add("tok-write", { sub: "member-3", scopes: ["read:Member", "write:Member"] });

		// Foreign Origin on POST, PUT, PATCH, DELETE → 403 before route runs and before store lookup
		for (const [method, path] of [
			["POST", "/club/members"],
			["PUT", "/club/members/1"],
			["PATCH", "/club/members/1"],
			["DELETE", "/club/members/1"],
		] as const) {
			const res = await fetch(`${baseUrl}${path}`, {
				method,
				headers: { cookie: "session=tok-write", origin: "https://evil.example" },
			});
			expect(res.status).toBe(403);
		}

		// Missing Origin on POST → 403
		const missingOrigin = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: { cookie: "session=tok-write" },
		});
		expect(missingOrigin.status).toBe(403);

		// Null Origin on POST → 403
		const nullOrigin = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: { cookie: "session=tok-write", origin: "null" },
		});
		expect(nullOrigin.status).toBe(403);

		expect(ClubController.writeCalls).toBe(0);
		expect(table.findCalls).toBe(0);

		// Same origin passes
		const sameOrigin = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: { cookie: "session=tok-write", origin: baseUrl },
		});
		expect(sameOrigin.status).toBe(200);
		expect(await sameOrigin.json()).toEqual({ createdBy: "member-3" });

		// Configured allowed origin passes
		const allowedOrigin = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: { cookie: "session=tok-write", origin: "https://app.club.example" },
		});
		expect(allowedOrigin.status).toBe(200);

		// GET with a foreign Origin is unaffected
		const foreignGet = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-write", origin: "https://evil.example" },
		});
		expect(foreignGet.status).toBe(200);
	});

	it("accepts both Bearer JWTs and session cookies in the same app, with Bearer writes unaffected by Origin", async () => {
		const authConfig = new AuthConfig();
		authConfig.secret = "super-secret-signing-key-at-least-32-bytes";
		authConfig.issuer = "https://auth.example";
		authConfig.audience = "https://api.example";
		await startApp({ authConfig });

		table.add("tok-dual", { sub: "cookie-user", scopes: ["read:Member", "write:Member"] });
		const tokens = app.services.resolve<TokenService>(TokenServiceToken);
		const jwt = await tokens.sign({
			sub: "jwt-user",
			scopes: ["read:Member", "write:Member"],
		});

		// Cookie request works
		const viaCookie = await fetch(`${baseUrl}/club/members`, {
			headers: { cookie: "session=tok-dual" },
		});
		expect(viaCookie.status).toBe(200);
		expect(await viaCookie.json()).toEqual({ sub: "cookie-user" });

		// Bearer JWT write with foreign Origin succeeds (unaffected by cookie CSRF check)
		const viaBearer = await fetch(`${baseUrl}/club/members`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${jwt}`,
				origin: "https://evil.example",
			},
		});
		expect(viaBearer.status).toBe(200);
		expect(await viaBearer.json()).toEqual({ createdBy: "jwt-user" });
	});
});
