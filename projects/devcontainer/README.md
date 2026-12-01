# @decohere/devcontainer

The base image for the Dev Container of every app Decohere scaffolds. It is an image only: the package is private, has no code and is never published to npm.

- **What is in it.** Node 24 on Debian trixie, pnpm 10, git, the GitHub CLI at a pinned release (`GH_VERSION`, recent enough to add a PR to a merge queue) and set up as git's sign-in to GitHub, the Postgres 16 client from PGDG (`psql`, `pg_dump`, `pg_restore`, `pg_isready`, matching the `postgres:16` a scaffolded app runs), the Auth0 CLI, `curl` and `wget` (VS Code and Cursor install their server with either; Antigravity IDE only with `wget`), a shell history that survives rebuilds, and `DECOHERE_TOOLS=1`, which tells `decohere` it runs where the scaffolding tools are. It runs as `node`.
- **Where it is published.** `ghcr.io/typesmiths/decohere/devcontainer` (`decohere.dockerImageRepository` in `package.json`). `forge docker` builds it, and the publish workflow (`.github/workflows/publish.yml`) pushes it with the release, beside the `create` image, tagged with the release version (and `latest` on the latest channel).
- **Apps pin it.** A scaffolded app's `.devcontainer/Dockerfile` starts `FROM ghcr.io/typesmiths/decohere/devcontainer:<version>`, the version of the scaffolder that made it (`templates/workspace/.devcontainer/Dockerfile` in [`@decohere/scaffold`](../scaffold/README.md)).
- **The Dockerfile is edited by hand.** `projects/scaffold/tests/devcontainer-base-image.spec.ts` checks what scaffolded apps rely on: the base, the tools, `DECOHERE_TOOLS` and writable volumes.

CI's `package` job builds the image on pull requests that change it, and builds a freshly scaffolded app's Dev Container on top of it to check the user, the tools and `DECOHERE_TOOLS`.
