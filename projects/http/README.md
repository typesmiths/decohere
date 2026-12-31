# @decohere/http

HTTP/API platform for Decohere: decorator-based controllers, routing, auth, OpenAPI, health, problem details, and the `HttpProvider` contract a web server implements. Architecture and the provider boundary: [architecture](../../docs/contributing/architecture/).

Controllers and services depend on the contracts exported from `@decohere/http`. The web server itself is a provider the app picks, in its own package: [`@decohere/http-fastify`](../http-fastify/README.md) (`FastifyProvider`) today. This package installs no web server.

The app itself is built with `Builder`, from `@decohere/core/hosting`, on a container from `@decohere/crucible`. This package gives it plugins: `http(provider, settings)` adds the web server, with `health()` and `auth()` beside it, so an app with no web API doesn't need this package.

```ts
import { Builder } from "@decohere/core/hosting";
import { ServiceContainerBuilder } from "@decohere/crucible";
import { health, http } from "@decohere/http";
import { FastifyProvider } from "@decohere/http-fastify";

await Builder.create(new ServiceContainerBuilder())
	.use(http(FastifyProvider, { controllers: [HelloController] }))
	.use(health())
	.buildAndStart();
```

Everything `http(...)` takes is on `HttpSettings`. `configureHttp(settings)` adds to them from elsewhere, such as a plugin of your own that brings its controllers.

## Testing an app

`@decohere/http/testing` starts an app on a free loopback port, so a test calls it over HTTP the way a client would, through routing, auth, validation and the real provider. `await using` stops it at the end of the block.

```ts
import { startTestApp } from "@decohere/http/testing";
import { createApp } from "../src/app.js";

it("says hello", async () => {
	await using api = await startTestApp(createApp());

	const response = await fetch(`${api.baseUrl}/hello`);

	expect(response.status).toBe(200);
});
```

`startTestApp(app)` takes a built app, or the promise `build()` returns. It starts it on `127.0.0.1:0` with no SIGTERM or SIGINT handlers, and gives back `baseUrl`, its origin (such as `http://127.0.0.1:41233`), `app` (its services are at `app.services`), `readEvents` for [streams](#testing-a-stream) and `stop()`. If the app fails to start, it is stopped and the error is thrown; that includes a hosted service whose `start()` throws, which isn't retried here (`startRetry: false`).

To test some controllers without the rest of the app (no database, no identity provider), `bootModule` builds an app of only those, on the provider you name, with the services you give it. The provider is required, so this package installs no web server for tests either:

```ts
import { config, EnvDataSource } from "@decohere/config";
import { bootModule } from "@decohere/http/testing";
import { FastifyProvider } from "@decohere/http-fastify";

it("greets with the configured greeting", async () => {
	vi.stubEnv("SAMPLE__GREETING", "Hi");
	await using api = await bootModule({
		provider: FastifyProvider,
		controllers: [HelloController],
		services: (services) => services.registerSingleton(SampleService),
		configure: (builder) => builder.use(config(EnvDataSource)),
	});

	const response = await fetch(`${api.baseUrl}/hello`);

	expect(await response.json()).toEqual({ message: "Hi" });
});
```

To stand in for a service, register an object under its class: `services.registerSingleton(UserService, { ensureFromPrincipal: async () => user })`. A scaffolded app comes with a spec like this, `tests/hello.controller.spec.ts`.

## Request context in log lines

Every line a `scribe.logger(...)` handle writes while a request is being served carries that request's `requestId`, and `principalId` (the principal's `sub`) once auth has checked it. That includes lines from services the controller calls, from middleware, and from an `@Sse()` stream while it runs. The app writes no code for it:

```ts
const log = scribe.logger("Orders");

@injectable()
export class OrderService {
	public async place(order: Order) {
		log.info("order placed"); // { name: "Orders", requestId: "…", principalId: "user-7", msg: "order placed" }
	}
}
```

The id is the client's `x-request-id`, or one generated for the request, and the response sends it back in the same header. Lines written outside a request (at start-up, in a hosted service) have neither field. Fields a child logger binds win over these.

To read it yourself, for auditing or to pass the id on to another service, call `requestContext.getCurrent()`. It returns `{ requestId, principalId? }`, or `undefined` outside a request.

### Work that outlives the request

The context follows everything a request starts, including a timer, an event handed to listeners or a loop it doesn't wait for. Without a hand-off, that work keeps logging the request's id and the user's `principalId` long after the response has gone. Start such work in `requestContext.detach(...)`, and it runs with no request context:

```ts
@Post()
public async place(@Request("body") order: PlaceOrder) {
	const placed = await this.orders.place(order);
	requestContext.detach(() => setTimeout(() => this.reminders.send(placed), 60_000));
	requestContext.detach(() => this.events.emit("order-placed", placed));
	return placed;
}
```

`detach` returns what its function returns, and outside a request it just runs it. Work the request awaits stays inside it, so don't detach that: its lines belong to the request.

`http(...)` does this with Node's `AsyncLocalStorage`, and hands the fields to scribe through `scribe.enrich` under the `"http.request"` key ([scribe: enrichers](../scribe/README.md#enrichers)).

## Serving a built UI

A module can serve its UI's build from its own API: one image, one origin, no CORS.

```ts
Builder.create(new ServiceContainerBuilder()).use(
	http(FastifyProvider, {
		controllers: [PortfolioController],
		statics: [{ prefix: "/ui/", directory: "ui" }], // https://host/ui/ serves ./ui/index.html
	}),
);
```

`directory` is resolved from the folder the app runs in (the process working directory), like `./config`. For a deployable that is `.package/`, where [`forge package`](../forge/README.md#forge-package-one-folder-a-plain-node-can-run) puts the UI (the `ui` declaration there). Add another entry to `statics` to serve more than one UI.

```ts
{
	prefix: "/ui/",
	directory: "ui",
	spaFallback: true,                        // default
	exclude: ["/docs/**"],                    // paths this mount never answers; default none
	index: "index.html",                      // default
	noCache: ["index.html", "remoteEntry.js"], // default
	immutable: /-[A-Za-z0-9_]{8,}\.\w+$/,        // default is a stricter hash pattern; false = never
	cacheControl: "public, max-age=0, must-revalidate", // default, for every other file
	onMissingDirectory: "fail",               // default in production; "warn" in development
}
```

### Rules

- **Public.** Static files are served before the HTTP pipeline: `@Authorize`, tokens, validation and middleware never apply to the prefix, with or without `auth()`. An API route next to it still answers `401`. They are not listed in OpenAPI.
- **Outside the rate limit.** A page load fetches dozens of files, so the API's limit would block ordinary use. Anything that is not a static file (including a `POST` to the prefix) is limited as usual. Security headers and CORS still apply.
- **Caching.** `index.html` and `remoteEntry.js` (the `noCache` list; a module-federation host loads the remote entry by a fixed name): `Cache-Control: no-cache`. A file whose name carries a content hash, such as `assets/index-DiwrgTda.js` or `style.3f9a8c1b.css` (8 or more letters, digits or `_` after a `-` or `.`, with a digit or a lower-then-upper pair): `public, max-age=31536000, immutable`. Everything else: `public, max-age=0, must-revalidate` with `ETag` and `Last-Modified`, so it is revalidated and answered `304`. `HEAD` and conditional requests work.
- **Client routes.** An unknown path under the prefix (`/ui/portfolio/42`) serves `index.html`, so a reload on a client route works. It decides by what is asking, and serves the app only when **all** of these hold: the method is `GET` or `HEAD`; the path has no extension and no dotfile (`/ui/assets/gone.js` is a real `404`); the `Accept` header includes `text/html` (what a browser sends when it navigates; `application/json` or `*/*` does not count); and the path is not under one of the app's own routes (below). Anything else gets the HTTP package's normal JSON `404`. `/ui` redirects to `/ui/`.
- **Safe paths.** `..` in any encoding cannot leave the directory, dotfiles answer `404`, and a directory is never listed.
- **Missing directory.** In production (`NODE_ENV` not `development` or `dev`) the app **fails at start** with the path that is missing. In development it logs a warning and boots, so the API runs before the UI is built; the prefix answers `404` until you restart with the UI built. Set `onMissingDirectory` to choose.
- **Prefix.** The global prefix does not apply to it. Two mounts work, and the more specific prefix wins (`/admin/` over `/`).

### Serving the UI from the root

```ts
Builder.create(new ServiceContainerBuilder())
	.use(
		http(FastifyProvider, {
			controllers: [PortfolioController], // /lp/portfolio, /module/manifest, ...
			statics: [{ prefix: "/", directory: "ui", exclude: ["/docs/**"] }],
		}),
	)
	.use(health());
```

`GET /` serves `index.html`, and so do `GET /portfolio/42` or any other client route a browser opens. The API keeps working because the provider matches a registered route before the static files; what needed care was an unknown path, where the app is the not-found handler. A request the HTTP package does not hand to the app gets the same JSON `404` as an app without a UI. A mistyped `GET /lp/portfolo` from an API client asks for JSON (or `*/*`), so it never gets HTML with status `200`.

**Under one of the app's own routes.** Without a global prefix, a path is under a registered route when its first segment is the first segment of any controller route, of `/health` and of the OpenAPI document. With a route `/lp/portfolio`, `/lp/portfolo` and `/lp/a/b` are API paths and answer the JSON `404` even to a browser; `/lpx` and `/portfolio` are not, and get the app. A route whose first segment is a parameter (`/:id`) says nothing and is skipped. So a client route cannot start with the same name as an API route.

**With a global prefix** (`globalPrefix: "/api"`) the HTTP package knows where the API lives, so it stops guessing: a path is the API's when it is under the prefix (`/api`, `/api/anything`, not `/apiary`) or at the OpenAPI path, and everything else is the UI's. `/lp/positions` gets the app even if a controller has `/lp/portfolio`, as long as that controller is under the prefix. Routes left out of the prefix (the probes, a controller with `globalPrefix: false`) are the API's too, with every path below them: `/health/x` is a JSON `404`, `/healthy` gets the app. Either way it only limits the fallback: a real file is still served, and a registered route is never shadowed.

**`exclude`.** Patterns for paths the mount never answers, neither a file nor the fallback (the request gets the JSON `404`), for anything the defaults get wrong. They are globs ([picomatch](https://github.com/micromatch/picomatch), `dot` on) matched against the full request path after decoding it and collapsing repeated slashes, not relative to the prefix: `*` is any characters within one segment, `**` crosses segments, `?` is one character. `"/docs/**"` covers `/docs`, `/docs/` and everything below.

Why this shape, and what is left (running the UI's own build): [ADR 0007](../../docs/contributing/adr/0007-serving-a-built-ui-from-http.md).

## Global prefix

```ts
Builder.create(new ServiceContainerBuilder())
	.use(
		http(FastifyProvider, {
			controllers: [PortfolioController], // /lp/portfolio -> /api/lp/portfolio
			globalPrefix: "/api",
			statics: [{ prefix: "/", directory: "ui" }],
		}),
	)
	.use(health()); // /health and /ready stay at the root
```

The `globalPrefix` setting puts every **controller route** under the prefix. It does not cover:

- **Static mounts** (`statics`): they have their own prefix.
- **The OpenAPI document**: it keeps its own absolute path (`/openapi.json` by default).
- **A controller that opts out** with `@Controller({ prefix: "/webhooks", globalPrefix: false })`, for paths something outside the app calls at a fixed place: webhooks, metrics.
- **The `/health` and `/ready` probes.** The health controller opts out, because Cloud Run, Kubernetes and most load balancers probe those paths at the root. `health({ underGlobalPrefix: true })` puts them under the prefix instead.

What stays out is decided by the controller, never by matching a path, so a controller of yours that declares `/health` is prefixed like any other.

The prefix is also what the static fallback treats as the API, see [Serving the UI from the root](#serving-the-ui-from-the-root).

## Errors

Every error the API sends is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem, with `Content-Type: application/problem+json`, so a client reads one shape:

```json
{ "type": "about:blank", "title": "Gone", "status": 410, "detail": "order 7 was cancelled" }
```

- **`throw new HttpError(message, status)`** answers `status`, with the message as `detail`. `UnauthorizedError`, `ForbiddenError` and `ValidationError` are kinds of it.
- **Validation** (a pipe, an OpenAPI request schema) answers `400` and lists each issue under `errors`: `{ "path", "message", "keyword" }`.
- **Something the request needs is down** (`DependencyUnavailableError` from `@decohere/core/hosting`, such as a data source that hasn't connected yet) answers `503`.
- **Nothing leaks.** A `401`, a `500` and that `503` carry no `detail`: the message is logged, not sent. Any other thrown error is a `500`.
- **The provider's own answers** are problems too: an unknown route (`404`, `detail: "Route GET:/nope not found"`), a body that isn't valid JSON or is too large, the rate limit.

A domain error names its problem with a `type` URI, and can add its own members:

```ts
class OutOfStockError extends HttpError {
	public constructor(sku: string) {
		super(`${sku} is out of stock`, 409, {
			type: "https://shop.example/problems/out-of-stock",
			title: "Out of stock",
			extensions: { sku },
		});
	}
}
// 409 { "type": "https://shop.example/problems/out-of-stock", "title": "Out of stock",
//       "status": 409, "detail": "SKU-1 is out of stock", "sku": "SKU-1" }
```

For an error that isn't an `HttpError`, such as one from a library, register an exception filter (`http(provider, { exceptionFilters: [...] })`, with `@Catch(TheError)`) and return `problemDetails.toResult(problemDetails.create(status, { detail }))`.

## Compression

Responses are compressed with `br` or `gzip`, whichever the client accepts (`Accept-Encoding`), in every environment. Nothing to switch on: the provider compresses with best-practice defaults, and you override them if you need to. The provider's compression library owns the policy; the HTTP package does not re-implement it. How `FastifyProvider` does it: [`@decohere/http-fastify`](../http-fastify/README.md#compression).

Defaults: on, a 1024-byte threshold, `encodings: ["br", "gzip"]` (no `deflate`), and the provider's own list of compressible types. `text/event-stream` is never compressed by default, because compression buffers output and events would arrive late. A client that sends no `Accept-Encoding` gets the plain body.

```ts
http(FastifyProvider, {
	controllers: [HelloController],
	compression: {
		threshold: 2048,                  // bytes, default 1024; not applied to streamed bodies
		encodings: ["br", "gzip"],        // in order of preference; "deflate" is allowed
		types: /^application\/vnd\.acme/, // content types to compress as well; don't match text/event-stream
		providerOptions: {},              // the provider's own options, merged last; not portable
	},
});
```

- **BREACH.** Compressing a response served over HTTPS that contains both a secret and input an attacker controls can leak the secret to someone who can watch response sizes. It mostly concerns HTML that reflects input next to a CSRF token. A JSON API that authenticates with a bearer token in a header is low risk, because the token is not in the body. If you render such pages, mask per-response secrets, do not reflect input beside them, or turn compression off for them.
- **Testing.** Node's `fetch` negotiates and decodes compression itself. To see what is on the wire, use `node:http` and read the body undecoded.

Why this shape: [ADR 0008](../../docs/contributing/adr/0008-response-compression-in-http.md).

## Server-sent events

A controller method can push events to the browser. Mark it `@Sse()`, make it an `async *` method (any `AsyncIterable` works), and yield messages:

```ts
import {
	Authorize,
	Controller,
	Get,
	LastEventId,
	Signal,
	Sse,
	type SseStream,
} from "@decohere/http";
import { setInterval } from "node:timers/promises";

@Controller({ prefix: "/lp" })
class PortfolioController {
	public constructor(private readonly book: PositionBook) {}

	@Authorize("read", "Portfolio")
	@Sse({ heartbeatMs: 15_000 })
	@Get("/portfolio/stream")
	public async *stream(
		@Signal() signal: AbortSignal,
		@LastEventId() lastEventId?: string,
	): SseStream {
		// A browser that reconnects sends the id of the last event it saw. Start after it.
		yield* this.book.replaySince(lastEventId);

		for await (const _ of setInterval(1000, undefined, { signal })) {
			yield { id: String(this.book.version), event: "pnl", data: this.book.snapshot() };
		}
	}
}
```

Browser side: `new EventSource("/lp/portfolio/stream")`. It reconnects by itself and sends `Last-Event-ID`.

### What the HTTP package does

- **Auth first.** The route goes through the same pipeline as any other: `@Authorize`, `@AllowAnonymous`, token checks, request validation and middleware all run before the handler. An unauthorised caller gets a normal `401` or `403` JSON response and no event is ever sent.
- **Format.** Responds `200 text/event-stream`. A yielded string is a `data:` line. A yielded `{ data, event?, id?, retry? }` sets those fields. Non-string `data` is written as JSON, and line breaks in `id` and `event` are removed so a value cannot inject another field.
- **Heartbeats.** After `heartbeatMs` (default 15 s) without an event, the HTTP package writes a `: heartbeat` comment so proxies do not close the idle connection. `heartbeatMs: 0` turns it off.
- **Cancellation.** `@Signal()` gives the handler an `AbortSignal` that aborts when the client disconnects or the app stops. Hand it to whatever the producer waits on (a timer, a subscription, a query). The generator is then stopped and its `finally` blocks run. If the producer ignores the signal, the HTTP package still ends the response, but the producer keeps running until its current `await` finishes.
- **Request scope.** Request-scoped services the controller received stay alive until the stream ends, then are disposed.
- **App stop.** `app.dispose()` (also what Flux calls on a reboot, and what a SIGTERM runs) aborts every open stream and waits for them to end before closing.
- **OpenAPI.** The `200` response is documented as `text/event-stream`, and a `@LastEventId()` argument shows up as the `Last-Event-ID` header parameter.

Why this shape, and what is left for later: [ADR 0005](../../docs/contributing/adr/0005-server-sent-events-in-http.md).

### Testing a stream

`@decohere/http/testing` boots your controllers as a real app on a free port and reads events from it:

```ts
import { bootModule } from "@decohere/http/testing";
import { FastifyProvider } from "@decohere/http-fastify";

it("streams the first three prices", async () => {
	await using api = await bootModule({
		provider: FastifyProvider,
		controllers: [PriceController],
		services: (c) => c.registerSingleton(PriceFeed),
		configure: (builder) => builder.use(auth()),
	});

	const { status, events } = await api.readEvents("/prices/stream", {
		count: 3,
		headers: { authorization: `Bearer ${token}` },
	});

	expect(status).toBe(200);
	expect(events.map((e) => e.data)).toEqual(["1", "2", "3"]);
});
```

`readEvents` stops and closes the connection after `count` events (default 1). `count: Infinity` reads until the server ends the stream, which is how you test that stopping the app closes it. A non-200 answer returns at once with `status` set and no events, so `401` and `403` are easy to assert. `comments` holds the `:` lines, so heartbeats are visible too. `await using` (or `api.stop()`) stops the app.

## Session cookies

An app that runs its own sign-in (emailed codes, passkeys) can authenticate requests with an `HttpOnly` session cookie checked against a stored session, standalone or alongside Bearer JWTs:

```ts
import {
	auth,
	defineAbilitiesFor,
	SessionCookie,
	type SessionStore,
	SessionStoreToken,
} from "@decohere/http";

@injectable()
export class DbSessionStore implements SessionStore {
	public constructor(@injectUnitOfWork() private readonly uow: IUnitOfWork) {}

	public async find(tokenHash: string, now: Date) {
		const session = await this.uow.findOne(Session, { where: { tokenHash } });
		if (session == null || session.isExpired(now)) {
			return null;
		}
		// Optional rolling renewal: return `renewedToken` + `maxAgeSeconds` and auth() writes
		// Set-Cookie on the response, even if the route throws an error after authentication.
		return { principal: session.toPrincipal() };
	}
}

builder
	.withServices((s) => s.registerRequestScoped(SessionStoreToken, DbSessionStore))
	.use(
		auth(defineAbilitiesFor, {
			session: {
				cookie: "session", // "__Host-session" on HTTPS, "session" on HTTP
				store: SessionStoreToken,
				origins: ["https://app.example.com"], // optional extra origins beside the app's own
			},
		}),
	);
```

- **Same pipeline.** `@Authorize`, `@AllowAnonymous`, `@CurrentUser()`, CASL abilities and `principalId` in log lines work the same as with JWTs. A missing or ended session answers `401`.
- **Request-scoped store.** `SessionStore` is resolved from the request's scope, so it can inject the request's unit of work and repositories. `auth()` hashes the cookie token with SHA-256 (`SessionCookie.hashToken`) before calling `store.find(tokenHash, now)`.
- **Cookie flags.** Cookies are formatted with `Path=/; HttpOnly; SameSite=Lax`, plus `Secure` and the `__Host-` prefix when served over HTTPS (or behind `x-forwarded-proto: https`). Use `SessionCookie` in sign-in and sign-out handlers to hash tokens and format matching `Set-Cookie` headers (`formatSetCookie`, `formatClearCookie`).
- **Cross-site write protection.** Every write (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated by the session cookie must send an `Origin` header matching the app's own origin or one in `session.origins` (also configurable under `auth.session.origins`). Missing or foreign origins answer `403` before the route runs. `GET`/`HEAD`/`OPTIONS` and Bearer-token requests are unaffected.
- **Beside JWTs.** When `AuthConfig` also sets a JWT strategy (`jwksUrl`, `publicKey`, `secret`, `discoveryUrl`), requests with `Authorization: Bearer …` verify as JWTs and requests without it check the session cookie.

## Hosted services

Hosted services, start steps and how the app starts and stops are in [`@decohere/core`: hosting](../core/README.md#hosting). `health()` adds the `/ready` probe that reports them.

## Working on this package

For contributors to Decohere: how the package is laid out and tested. Using it needs nothing below.

`http` holds the contracts a web server implements (`HttpProvider` in `routing/http.types.ts`, registered under core's `AppServerToken`); [`@decohere/http-fastify`](../http-fastify/README.md) is the provider. Folders in `src/`:

- `http/`: the `http(...)` plugin and its settings, security headers, compression and static-file options.
- `routing/`: controllers, route decorators, pipes, middleware, exception filters, problem details and request context.
- `auth/`: the `auth()` plugin, token checks, principals and CASL authorization.
- `openapi/`: the OpenAPI document and request validation. `sse/`: server-sent events. `health/`: `health()`, `/health` and `/ready`.
- `app/`: the `Module` base class. `testing/`: `startTestApp`, `bootModule` and the event reader (`@decohere/http/testing`).

The canonical suites are `tests/*.integration.spec.ts`, run on `FastifyProvider`; `*.pentest.spec.ts` and units cover crypto and SSRF edges ([testing](../../docs/contributing/testing/README.md#canonical-suite-ownership)). Specs are in `tests/` today and move beside the code ([ADR 0027](../../docs/contributing/adr/0027-code-design.md)).
