# Testing

The rules for tests in this repo. Commands for running them: [contributing](../). Patterns: [how-tos](#how-tos).

## Behavior over internals

Test what the program does for its users (files written, HTTP responses, exit codes), not that a collaborator was called.

- Each concern has one canonical behavior suite (table below). Write it first.
- Unit tests cover only edges that suite cannot see. That is where `vi.mock` and `toHaveBeenCalled` belong.
- Never keep two suites that assert the same behavior.

## Executable behavior before type contracts

[Forge](../../../projects/forge/README.md) transpiles with SWC and [Flux](../../../projects/flux/README.md) runs the output without waiting for a typecheck. A green typecheck does not prove the process starts or a route responds; a test does. So:

1. Run the program and exercise the behavior.
2. Prove it with the smallest executable test: a behavior suite for user-visible results, a unit for an isolated edge.
3. Fix types and run `pnpm run typecheck` before review. Type errors are deferred from the inner loop, never accepted.

## When the merge queue catches what a PR didn't

`verify-release` in the merge queue is the slowest check, and a failure there drops the PR from the queue after its review. When it catches a bug, fix it, then add a test at the cheapest level that could have caught it. If no cheaper test can, say why in the PR.

## Canonical suite ownership

| Concern | Canonical behavior suite | Units only for |
|---|---|---|
| scaffolder tree | `projects/scaffold/tests/cli.integration.spec.ts` | contract edges |
| a recipe runs as it is | `projects/scaffold/src/templates/recipes.spec.ts`, plus each recipe's own `tests/` | none |
| each `decohere add` step, once on a recipe | `projects/scaffold/src/steps/add-steps.integration.spec.ts` | Auth0 setup in `auth.wiring.spec.ts` |
| a generated app's types | `projects/scaffold/e2e/generated-app-types.e2e.spec.ts`, against the release build, in CI's `package` job on PRs | none |
| what a user installs | `projects/create/e2e/real-install.e2e.spec.ts`, against a temporary registry, in CI's `verify-release` job in the merge queue | `runInBuilder` and argv in `projects/create/tests/runner.spec.ts` |
| product CLI shape | `projects/cli/tests/product.integration.spec.ts` | per-module forge, flux and create suites |
| forge CLI | `projects/cli/tests/forge.integration.spec.ts` | action edges the CLI cannot see |
| flux CLI | `projects/cli/tests/flux.integration.spec.ts` | HotReloadServer edges in `projects/flux/tests/hmr.server.spec.ts` |
| HTTP | `projects/http/tests/*.integration.spec.ts`, on `FastifyProvider` | crypto, SSRF and `*.pentest.spec.ts` edges |
| HTTP on Fastify (compression, static files) | `projects/http-fastify/tests/*.integration.spec.ts` | none |
| data's unit of work, on every provider | the cases in `projects/data/data/tests/contract/cases.ts`: on the SQL providers in `unit-of-work.contract.docker.spec.ts`, against Postgres, MikroORM's writes snapshotted as the reference; on the memory provider in `unit-of-work.contract.spec.ts`, on its own mapping and on TypeORM's and MikroORM's | the query types in `projects/data/data/tests/query.types.spec.ts`; what `typeOrm()` takes as entities in `projects/data/data-typeorm/src/database-options.types.spec.ts`; configuration checks in `projects/data/data/tests/data-sources.spec.ts`; database setup and roles in `projects/data/data-postgres/tests/`; the memory store's keys, locks and copies in `projects/data/data-memory/src/memory-store.service.spec.ts`; the models each ORM's mapping reads in `type-orm-mapping.provider.spec.ts` and `mikro-orm-mapping.provider.spec.ts` |
| scribe facade | `projects/scribe/scribe/tests/scribe.integration.spec.ts` | env helpers, console edge cases |
| scribe + pino | `projects/scribe/scribe-pino/tests/scribe-pino.integration.spec.ts` | `pinoRecipe.transport` plan shapes, transport guard |
| scribe + JSON console | `projects/scribe/scribe-console/tests/json-console.adapter.integration.spec.ts` | none |

CLI behavior suites run in-process against memfs: `RootModule.create([...])`, then `app.run(["forge", "build"])`.

## Where tests go and where they run

Projects are defined in the root `vitest.config.ts`.

| File | Place | Run by |
|---|---|---|
| `*.spec.ts` | beside the file it tests: `src/routing/router.service.spec.ts` next to `src/routing/router.service.ts` ([ADR 0027](../adr/0027-code-design.md); a [sample](../style/README.md#samples)). Specs still in a package's `tests/` folder move package by package | `pnpm test` (project `unit`) |
| `*.integration.spec.ts` | a behavior suite, beside the package's `index.ts` or the subdomain it exercises (still in `tests/` until its package moves) | `pnpm test` |
| `*.docker.spec.ts` | the same, and needs a Docker daemon (for example real Postgres) | `pnpm test:docker` (project `docker`), and CI |
| `*.spec.ts` under `e2e/` | `e2e/` beside `src/`; drives built CLIs or images, real disk | `pnpm run test:e2e` (project `e2e`), and CI |
| fixtures and test-only helpers | `tests/__fixtures__/` and `tests/` (or `e2e/__fixtures__/`) until forge's release build leaves them out of `src/` | |

- `pnpm test` must pass on a fresh clone with no Docker, network or tokens. Use loopback servers, memfs or IP literals, not real hosts.
- `unit` and `docker` load `vitest.setup.ts`, so `fs`, `glob` and `import()` read memfs. Tests stay in memory; the real disk is for what a test can't keep in memory, such as a child process or worker thread ([when, and how](how-tos/module-load-hooks-with-memfs.md)). `e2e` uses the real disk.

## How-tos

The how-tos quote real specs, which still sit in `tests/` and import `../../src/…`. Beside the code, the same import is `./x.js`.

| Article | Use it to |
|---|---|
| [Files in memory (memfs)](how-tos/module-load-hooks-with-memfs.md) | Work with the default memfs `fs`, `glob` and `import()`, or opt out |
| [Fail-fast glob mock](how-tos/vitest-glob-automock-fail-fast.md) | Stub `glob` per test in a pure unit |
| [Mocking a collaborator](how-tos/vitest-mocking-with-type-safety.md) | Mock with real types, and assert your code rather than the mock |
| [Constructor spy under DI](how-tos/vitest-constructor-spy-with-di.md) | Assert what crucible injected into a constructor |
| [Asserting Scribe logs](how-tos/spying-on-scribe-loggers.md) | Check what was logged |
| [Env-dependent decorators](how-tos/testing-environment-variables-with-decorators.md) | Test a decorator that reads the environment at import time |
