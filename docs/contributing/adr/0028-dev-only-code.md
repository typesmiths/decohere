# 0028. Dev-only code lives in `*.dev.ts` or `dev/`, excluded from release builds and guarded statically

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

Applications need local-development-only code that must never ship in production builds or container images: quick auth bypasses or account switchers, local database seeders, fake email/SMS/payment adapters, and debug routes.

Gating those features behind `process.env.NODE_ENV` checks at run time is fragile: a misconfigured environment fails open, and the routes and handlers still ship inside `.package/` and Docker images. Putting dev code in a separate sibling package (`@app/club.dev`) adds boilerplate and collides with `flux serve <slice>` discovery.

Because Forge compiles TypeScript file-by-file with SWC rather than running a whole-program tree-shaking bundler, compile-time `if (__DEV__)` defines cannot strip decorators (`@Controller`, `@injectable`) or side-effectful imports deterministically.

## Decision

- **File-level convention:** `*.dev.ts`, `*.dev.tsx`, `*.dev.mts`, `*.dev.cts`, and anything under a `dev/` folder (`dev/**`, `**/dev/**`) are reserved for local development.
- **`Release` excludes them:** Forge's `Release` configuration ignores those patterns, so `forge build --configuration release` and `forge package` never compile or ship them in `dist/release/` or `.package/`. `Debug` (used by `flux serve` and tests) compiles them normally.
- **Static release leak check:** `DevImportGuard` runs during `forge build --configuration release` and `forge typecheck --configuration release` (and any configuration whose `ignore` excludes dev-only files). It scans every shipped source file's imports (static, `import type`, re-exports, `export type`, side-effect, and dynamic literal `import(...)`, both relative and across workspace packages) and fails before emitting if any shipped file imports a dev-only target.
- **Dev entrypoint in Flux:** `src/main.ts` stays pure production composition. When a sibling `main.dev.ts` (or `main.dev.tsx`) exists in the active configuration, `flux serve` boots it automatically with full HMR; `--no-dev` boots `package.json` `main` directly so developers can test exact production composition locally.
- **Composable layering:** Apps expose their composition through `createApp(...plugins: BuilderPlugin[])` (using `Builder.use(...plugins)`, `configureHttp`, and `containerBuilder.override`), so `main.dev.ts` layers dev controllers, hosted services, and service overrides onto production composition without duplicating it.

Rejected:

- **Compile-time `if (__DEV__)` dead-code elimination.** Forge is a file-by-file SWC compiler, not a whole-program bundler; decorator registration and side-effectful imports would not strip reliably.
- **Runtime `NODE_ENV` switches.** Dev code still ships in production artifacts and depends on runtime configuration not failing open.
- **Separate sibling `*.dev` workspace packages.** Creates unnecessary package boilerplate and conflicts with directory-slice `flux serve`.

## Consequences

- Security auditing is trivial: production entrypoints and shipped modules cannot import dev-only code, enforced at build and typecheck time.
- Dev-only files may import `devDependencies` (such as test/fake data helpers) without tripping `forge dependencies sync --configuration release`, since `Release` ignores them.
- `flux serve` picks up `main.dev.ts` with zero flags; `--no-dev` verifies production wiring locally.
- Non-dev directories must not be named literally `dev/`.

## History

- 2026-12-03: Decided.
