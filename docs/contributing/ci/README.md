# CI and release

CI stores no secrets or variables. npm publishing uses Trusted Publishing (OIDC) from the `npm-publish` environment, GHCR pushes use the workflow's own `GITHUB_TOKEN`, and the packages are public on npm, so reading them needs no token. A ci-tools test fails if any file under `.github/` mentions `NODE_AUTH_TOKEN` or `_authToken`.

## What runs when

| Event | What runs |
|---|---|
| Pull request (this repo or a fork) | CI: lint, typecheck, unit tests, release build and publish dry run. Images are built only when their files change, and Docker-backed tests run only when data code changes. Read-only token, no secrets. |
| Merge queue (`merge_group`) | The full run, on the PR combined with `main` and the PRs ahead of it, docs-only or not: lint, typecheck, the package check, the coverage gate, Docker-backed tests, one release build stamped with its dev version, and **verify-release**, which uses that build from a temporary registry. If any of it fails, the PR leaves the queue and `main` never sees it. |
| Push to `main` | No CI: the queue tested this exact commit. **Publish** finds the queue's CI run for the commit and uploads its build to the npm `dev` dist-tag, and **Pages** deploys with that run's coverage. |
| Push to `release/<major>.<minor>` | A patch to a release: the full run, as in the queue, since these commits don't go through it. Nothing publishes until you start a release. See [Patching a release](#patching-a-release). |
| Started by hand | **Stable release**: gives a tested build its stable version, checks it, and publishes it to npm `latest`. See [Stable release](#stable-release). |
| Nightly 03:17 UTC | Bench on `main`, then Pages (benchmark charts). |
| Nightly 06:00 UTC | npm audit. |

`main` accepts changes only through the merge queue, with squash merges, and requires the `ci` check. Branch protection asks for that check on the pull request and on the queue's commit, never on a commit already on `main`, so `main` needs no CI run of its own. The queue fast-forwards `main` to the commit it tested, so that commit's SHA finds its run. A branch without a pull request gets no CI; open a draft PR. Docs-only changes (nothing matching [`code-paths-filter.yml`](../../../.github/ci/code-paths-filter.yml)) skip the suite on pull requests and `release/**` pushes, and the `ci` check still passes. `workflow_dispatch` and the merge queue never skip for docs. Nothing in the normal flow needs a run started by hand: the queue's run is the one that counts.

An admin can merge past the queue. That commit has no queue run, so Publish stops with an error saying so and nothing ships; the next change through the queue publishes both.

## The flows

A pull request:

```mermaid
flowchart LR
  pr["PR"] --> checks["Quick checks<br/>lint, types, tests, build"]
  checks --> queue["Merge queue"]
  checks -- fails --> stop["Can't merge"]
```

The merge queue, and the push to `main` it makes:

```mermaid
flowchart LR
  queue["Merge queue"] --> build["Full checks<br/>and one build"]
  build --> verify["Verify<br/>use it as a user would"]
  verify --> main["main"]
  main --> publish["Publish that build<br/>to npm dev"]
  publish --> latest["Promote to latest<br/>you start it"]
  verify -- fails --> out["PR leaves the queue<br/>main unchanged"]
```

A stable release:

```mermaid
flowchart LR
  tested["Tested version<br/>on main"] --> release["Release<br/>you start it"]
  release --> stamp["Set the version on<br/>the tested build"]
  stamp --> verify["Verify<br/>use it as a user would"]
  verify --> ship["Publish to npm latest<br/>and push images"]
  ship --> base["PR raising main's<br/>base version"]
  verify -- fails --> stop["Nothing published"]
```

## Workflow files

| File | Role |
|---|---|
| [`ci.yml`](../../../.github/workflows/ci.yml) | The suite; required check `ci`. |
| [`promote-latest.yml`](../../../.github/workflows/promote-latest.yml) | Started by hand: moves npm `latest` to a version that fully shipped. |
| [`publish.yml`](../../../.github/workflows/publish.yml) | On a push to `main`: the merge queue's build of that commit to npm, Docker images, `v*` tag. Started by hand: a stable release. |
| [`pages.yml`](../../../.github/workflows/pages.yml) | On a push to `main`: coverage (from the queue's run) and status badges to GitHub Pages. |
| [`bench.yml`](../../../.github/workflows/bench.yml) | Nightly benchmarks on `main`, deployed to Pages. |
| [`clear-benchmark-history.yml`](../../../.github/workflows/clear-benchmark-history.yml) | Manual: redeploys Pages with an empty benchmark history. |
| [`npm-audit.yml`](../../../.github/workflows/npm-audit.yml) | Nightly `pnpm audit` report. |
| [`setup-node-pnpm`](../../../.github/actions/setup-node-pnpm/action.yml) | Composite action: pnpm, Node, install, optional git identity. |
| [`publish-prepare`](../../../.github/actions/publish-prepare/action.yml) | Composite action: downloads CI's release build for Publish and applies its version. |
| [`tested-build`](../../../projects/ci-tools/src/release/tested-build.command.mjs) | Script: the CI run whose build ships a commit (the queue's, on `main`), or an error saying there's none. |
| [`verify-release`](../../../.github/actions/verify-release/action.yml) | Composite action: uses a build from a temporary registry, the way a user does. |
| [`failure-report`](../../../.github/actions/failure-report/action.yml) | Composite action: puts why a failed job failed on the run's summary page. |
| [`code-paths-filter.yml`](../../../.github/ci/code-paths-filter.yml) | Which paths count as code for CI and Publish. |

## When a run fails

The run's summary page says which step failed and why, with the step's last lines and a link to its full log. Every workflow does this through [`failure-report.mjs`](../../../projects/ci-tools/src/github/failure-report.mjs), so a script only has to print its reason before exiting. In `ci.yml` it's a step in the `ci` job; elsewhere it's a `failure-report` job, which a test requires of every workflow.

## CI (`ci.yml`)

`changes` decides whether to run the suite; these jobs run and `ci` fails if any that ran didn't pass:

The **full run** is the merge queue, a push to `release/**` and a run started by hand; a pull request runs the rest.

- **lint/typecheck**: `lint:check` (oxlint, Prettier, `forge paths --check` and `design:check`), `typecheck`, actionlint, a check for packages not on npm yet, and `pnpm audit`, which fails on high or critical advisories. The nightly `npm-audit.yml` keeps the audit issue.
- **test (1/3, 2/3, 3/3)**: unit tests split across three jobs, on pull requests. The full run has **coverage** instead.
- **coverage** (full run): the unit tests with coverage thresholds. It uploads coverage for Pages.
- **test-docker**: Docker-backed tests. In the full run, and on a PR that changes data code.
- **build** (full run): stamps the dev version, syncs dependency versions and uploads the release build as `forge-release-beta-<run>`. In the queue, that's the build Publish ships.
- **package** (everywhere): one release build, dependency drift report, a generated app typechecked against that build ([`generated-app-types.e2e.spec.ts`](../../../projects/scaffold/e2e/generated-app-types.e2e.spec.ts)) and `forge publish --dry-run`. When the image files changed, it also packs `create.tgz`, runs `forge docker --dry-run` (images built, not pushed), and builds a generated app's Dev Container on that base image.
- **verify-release** (full run): takes `build`'s build, runs the quick e2e specs for the build and the forge CLI, publishes it to a temporary registry ([Verdaccio](../../../.github/ci/verdaccio.yaml)) inside the job, builds the images, checks the scaffolder in the `create` image matches its tag, then runs [`real-install.e2e.spec.ts`](../../../projects/create/e2e/real-install.e2e.spec.ts): the real launcher, the generated app's install, typecheck, build, test, lint and `/health` on exact pnpm versions, the generated Dev Container, with and without Postgres, and the install steps in the docs. If it fails in the queue, the PR leaves the queue, so the break never reaches `main` or npm ([ADR 0020](../adr/0020-test-the-real-install-before-publishing.md)).

`gh workflow run ci.yml --ref <branch>` runs the full run on a branch without publishing. The normal flow never needs it: the queue runs the same jobs on the commit that lands.

## Publish (`publish.yml`)

Runs on a **push** to this repository's `main`, which only the merge queue makes. It also runs a [stable release](#stable-release), started by hand.

The queue's CI run chooses a dev version once, before its release build: `0.0.1-dev.20261104.512` is the commit's UTC date and CI's run number. Publish reads that version from the build and never works it out again ([ADR 0019](../adr/0019-dev-versions-from-the-ci-run.md)).

1. **guard**: skips when nothing but docs changed since the last commit that shipped (the newest `v*` tag behind it, not just the parent: the merge queue can land a code PR and a docs PR in one push), when the commit is no longer the branch tip, or when it already has a `v*` tag. Otherwise it finds the queue's successful CI run for this commit by its SHA, waiting a few minutes if that run is still finishing, and checks its `forge-release-beta-<run>` build is still there. The run is linked on the summary page. With no such run (the commit skipped the queue) or no build, it fails with a message and nothing publishes; Publish never builds one itself.
2. **verify**: probes npm and GHCR for this version and outputs which steps to skip. It fails if a package name isn't on npm yet, which the merge queue should already have stopped.
3. **docker**: the only job with `packages: write`. Builds and pushes the `create` and `devcontainer` images (plus `:latest` for a stable release), trying the push once more if it fails. The images unpack a local tarball, so they don't need the packages on npm.
4. **check-images**: after **docker**, with no login, confirms anyone can read both images. It doesn't test that npm serves the packages: `verify-release` already tested them, `forge publish` fails if an upload fails, and **Promote to latest** refuses a version missing from any package.
5. **npm**: after **check-images**, `forge publish --channel dev` from `main`, `--channel latest` for a stable release, over OIDC. Skipped if the version is already on npm. Publishing moves the channel's tag at once, so it waits for the images: if a push fails, nothing reaches npm, and `npm create @decohere@dev` stays on the last version that fully shipped.
6. **tag**: after **npm** and **check-images**: `forge tag --prefix v --push`.

A `v*` tag means that commit fully shipped. If any step fails there is no tag, so re-running Publish is safe: npm and Docker each skip what is already published.

GHCR accepts the `GITHUB_TOKEN` only for images whose **Manage Actions access** gives this repository the **Write** role (set once per image). The default `GITHUB_TOKEN` is read-only: jobs declare their own `permissions`, and a caller of a reusable workflow grants what the callee needs.

## Stable release

A stable release ships a version the merge queue already tested, without running those tests again. It lives in `publish.yml` because npm's trusted publishing is tied to that file.

1. Pick a version that has a `v*` tag and is under 14 days old, since that's how long its build is kept.
2. Try it first. A dry run does everything up to publishing, and it's the default:

   ```bash
   gh workflow run publish.yml -f tested_version=0.0.1-dev.20261105.110 -f version=0.1.0
   ```

3. Release it for real, with `-f dry_run=false`.
4. Open the PR linked in the run's summary, and merge it. It raises the base version in the root `package.json` ([ADR 0019](../adr/0019-dev-versions-from-the-ci-run.md)), or dev versions would sort below the release.

What it does:

- **release-build** downloads the build CI tested (the queue's run of that commit, or for a version from before 2026-11-23, its run on `main`), and changes only the version and `@decohere/*` pins in its `package.json` files. It fails if the old version appears anywhere else. It then rebuilds the images, because the scaffolder pins versions, and runs the same **verify-release** checks as the merge queue.
- **npm**, **docker**, **check-images** and **tag** run as for any publish, with `latest` as the npm tag and `v0.1.0` on the tested commit.
- **release-finish** creates the GitHub Release, and pushes the branch for the PR in step 4. It can't open the PR itself, because this repo doesn't let Actions create PRs.

Changesets are off ([ADR 0003](../adr/0003-no-changesets-until-public-release.md)): you choose the version, and the release notes are generated from merged PRs. 

### Patching a release

Use this when `main` has moved on and you need to fix a release without shipping what came after it.

1. Land the fix on `main` first.
2. Cut the branch from the release's tag, and cherry-pick the fix. Pushing the branch runs full CI, because its commits don't go through the merge queue:

   ```bash
   git switch -c release/0.1 v0.1.0
   git cherry-pick <fix>
   git push -u origin release/0.1
   ```

3. Once CI passes on it, try the release, then run it with `-f dry_run=false`:

   ```bash
   gh workflow run publish.yml -f patch_branch=release/0.1 -f version=0.1.1
   ```

It takes the build CI made of that branch's latest commit on push, and carries on as above. It refuses a commit with no passing CI run, a version that doesn't belong on the branch, or one that isn't newer than npm `latest`: a patch to an older line would take `latest` backwards, and there's no separate tag for those yet. The base version PR is only offered if `main` isn't already further on.

## Pages

GitHub Pages (<https://typesmiths.github.io/decohere/>) holds the badges and benchmark charts. `main`'s status badge shows Publish's last run on `main`, since CI doesn't run there. `pages.yml` (on a push to `main`, with the coverage from the queue's run of that commit), `bench.yml` and `clear-benchmark-history.yml` each deploy the whole site and share one concurrency group. Each carries over what it does not regenerate.

## Benchmarks

Results: <https://typesmiths.github.io/decohere/benchmark.html>. Report only, never a merge gate.

Suites: `flux-serve` (a real `flux serve` process: start, and reboot after a save), `flux-load` (compiling and importing an app in process, cold and warm), `flux-transpile` (SWC alone), `flux-run` (`flux run` of a one-line script on the installed CLI, since running from source always loads the TypeScript compiler; it builds into `dist/release`) and `forge-build` (the cli e2e fixtures, per configuration).

```bash
pnpm bench                       # every suite, compared with your last saved run
pnpm bench flux-serve flux-load  # some suites
pnpm bench:save                  # also append to projects/ci-tools/dist/ci/bench/bench-history.json
```

`BENCH_SAMPLES` (default 10) sets samples per benchmark. Runs are compared only within one machine type, which keeps its last 30 runs. Shared runners vary, so read the trend and measure a change locally.

Each night [`nightly.mjs`](../../../projects/ci-tools/src/bench/nightly.mjs) runs tonight's commit and the previous nightly's on the same runner, 2 rounds each. A benchmark more than 20% slower in both rounds opens or updates the issue `perf(bench): <id> is slower`.

## npm audit

`npm-audit.yml` runs `pnpm audit` daily at 06:00 UTC and opens or updates the `security(ci): npm audit vulnerabilities detected` issue. It never fails on findings; the merge gate is the audit step in CI.

## Published packages

All under `projects/`, all public on npm: `@decohere/` `core`, `http`, `http-fastify`, `config`, `data`, `data-postgres`, `data-mikro-orm`, `data-typeorm`, `data-memory`, `workspace`, `devkit`, `testing`, `crucible`, `scribe`, `scribe-pino`, `scribe-console`, `forge`, `flux`, `cli`, `create`, `scaffold`, `ci-tools`. The Vitest plugin is `@decohere/forge/vitest`. `devcontainer` is private and ships only as an image.

The repo installs no published `@decohere/*` package (`tools/register.mjs` runs everything from source), so a bad publish cannot break CI.

## Adding a new npm package

CI publishes and promotes over Trusted Publishing, with no npm token. For that, each package needs, on npm:

- its **name**, since npm attaches a Trusted Publisher only to a name that exists, and creating one needs an owner's login;
- a **Trusted Publisher for `publish.yml`**, to publish;
- a **Trusted Publisher for `promote-latest.yml`**, to move `latest`, allowed dist-tags and not publishing.

Missing one shows up only after merge: Publish fails partway through a release, or Promote to latest can't move the package. Contributors need no npm access: on their PR, **lint/typecheck** leaves a notice naming a package not on npm yet and stays green. In the merge queue the same check fails until the name exists, and warns about a name on npm that Publish has never published, since that one may lack its Trusted Publishers (only a logged-in owner can see them).

When the PR is ready to merge, an owner runs the command the check prints, from the repo root of any checkout (`main` is fine, since a named package needn't be in it):

```bash
npm login
pnpm npm:bootstrap --otp <code> @decohere/<name>   # without names: every package in this checkout
```

[`npm-bootstrap.mjs`](../../../projects/ci-tools/src/github/npm-bootstrap.mjs) checks every package (or the ones named) and does only what is missing: the first publish of the name, the `publish.yml` Trusted Publisher (`npm trust github`), and the `promote-latest.yml` one, copied from a package that has it. The first publish is a stub, `0.0.0-bootstrap.0` with a package.json and a README, on the `bootstrap` tag: it only claims the name, and CI publishes the package built. npm points `latest` at a name's first version, so `latest` is the stub until [Promote to latest](#promote-to-latest) moves it. A name that isn't on npm must be in a `package.json` on some branch of the repo, so a typo can't claim one. It reads everything first, so one code covers the changes. npm wants the code even to read Trusted Publishers, so `--otp` is required, also with `--dry-run`, which prints what it would do. With nothing missing it changes nothing, so it is safe to run any time. Then add the PR to the merge queue. Doing this only when it's ready avoids leaving an unused name on npm if the PR is abandoned.

`npm trust` has no flag for the dist-tag permission, so the promote publisher goes through the registry endpoint `npm trust` itself uses, which npm doesn't document. The script reads the login `npm login` saved in your npmrc and never prints it. If no package has a promote publisher to copy, it says how to add one on npmjs.com, and changes nothing.

## Promote to latest

[`promote-latest.yml`](../../../.github/workflows/promote-latest.yml) moves `latest` to a version already on `dev`, with no login or OTP. Start it from the Actions tab, or:

```bash
gh workflow run promote-latest.yml                       # what dev points at
gh workflow run promote-latest.yml -f version=<version>
```

With no version it reads `dev` with `npm dist-tag ls`, which is current as soon as Publish moves it; `npm view` can serve the old value for a minute or more. It stops with nothing moved if `latest` is already a stable version and this one is a dev version, if any package lacks the version, or the version has no `v*` tag on GitHub, which means it didn't fully ship. It asks GitHub for the tag (`git ls-remote`) because the workflow's checkout is shallow and holds only the newest commit's tags. It also stops if the version is under a day old, because current pnpm skips versions that new and would install an older one; `-f allow_young=true` overrides that. Run it again if it stops partway: packages already there are skipped.

**Setup.** Each package needs a Trusted Publisher for this workflow, separate from its `publish.yml` one: `pnpm npm:bootstrap` adds it ([Adding a new npm package](#adding-a-new-npm-package)). npm's docs say a new publisher must complete a successful publish within 2 days, so run the workflow soon after.

## Changing npm by hand

When the workflow can't do it, changes on npm run from an owner's machine, on the owner's npm login.

- **Log in through the browser.** `npm whoami` shows whether you're logged in; if not, run `npm login`. The owner does this; agents don't.
- **Use one OTP code, not access tokens.** Every npm write needs 2FA. With `--otp=<code>` npm uses the code; without it, npm asks you to log in again in the browser for each package. Agents ask the owner for a code and never ask them to create a token.
- **Run all the packages in one command.** A code expires in about 30 seconds, so go in parallel, not one by one.

To point `latest` at a version on every package without the workflow:

```bash
VERSION=<version>   # must already be on npm for every package; check the dev tag
read -rp "OTP code: " OTP
printf '%s\n' core http http-fastify config data data-postgres data-mikro-orm data-typeorm data-memory workspace devkit testing crucible scribe scribe-pino scribe-console forge flux cli create scaffold ci-tools |
  xargs -P 22 -I{} npm dist-tag add "@decohere/{}@$VERSION" latest --otp="$OTP"
```

If some fail because the code expired, run it again with a new code; repeating a package that already moved does no harm. A `+latest: ...` line means that package moved. `npm view` can show the old tag for a minute or so afterwards, so don't take that as a failure or retry because of it; `npm dist-tag add` warning `already set` confirms the move. Then check with `npm view @decohere/<name> dist-tags`.

## Emergency manual release

Only when CI is unavailable. Needs `npm login` as a member of the `@decohere` org. Publishes npm packages only, no images.

```bash
git checkout main && git pull --tags
pnpm install
pnpm forge version --channel dev --build-number 1000000   # above any CI run that day; add one for a second release
pnpm forge dependencies --configuration release sync
pnpm forge build --configuration release
pnpm forge publish --channel dev --dry-run
pnpm forge publish --channel dev --prompt-otp
pnpm forge tag --prefix v --push
```
