import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");

const DOCKERFILE = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../devcontainer/Dockerfile",
);

describe("published app Dev Container base image", () => {
	it("has the Auth0 CLI at a pinned version, and says it has Decohere's tools", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toMatch(
			/auth0-cli\/v\d+\.\d+\.\d+\/install\.sh \| sh -s -- -b \/usr\/local\/bin v\d+\.\d+\.\d+/,
		);
		expect(content).toContain("ENV DECOHERE_TOOLS=1");
	});

	it("starts from a slim base on a named Debian release", () => {
		const onDisk = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(onDisk).toMatch(/^FROM node:24-trixie-slim$/m);
	});

	it("installs what the slim base leaves out, before the steps that use it", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		const tools = content.indexOf(
			"apt-get install -y --no-install-recommends ca-certificates curl git less openssh-client procps wget",
		);
		expect(tools).toBeGreaterThan(-1);
		expect(tools).toBeLessThan(content.indexOf("auth0-cli/"));
	});

	it("leaves its volumes writable by any user ID, because a Dev Container can change node's", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toContain("chmod 777 /workspace/node_modules");
		expect(content).toContain("chmod -R a+rwX /commandhistory");
	});

	it("includes writable bash history, pnpm, gh, and node user", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toContain("ENV HISTFILE=/commandhistory/.bash_history");
		expect(content).toContain("chown -R node /commandhistory");
		expect(content).toContain("PROMPT_COMMAND='history -a'");
		expect(content).toContain("pnpm@10");
		expect(content).toContain("USER ${USERNAME}");
		expect(content).toContain("bootloader.js");
	});

	it("has gh at a pinned release from GitHub's own apt repository, new enough for merge queues", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toContain("https://cli.github.com/packages");
		expect(content).toContain("install -y --no-install-recommends gh=${GH_VERSION}");
		const pinned = /^ARG GH_VERSION=(\d+)\.(\d+)\.(\d+)$/m.exec(content);
		expect(pinned).not.toBeNull();
		expect(Number(pinned![1]) * 1000 + Number(pinned![2])).toBeGreaterThanOrEqual(2_106);
	});

	it("lets git sign in to GitHub through gh, for every user", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toContain(
			"git config --system --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential'",
		);
	});

	it("has the Postgres 16 client from PGDG, to match the scaffold's postgres:16", () => {
		const content = realFs.readFileSync(DOCKERFILE, "utf8");
		expect(content).toContain("https://apt.postgresql.org/pub/repos/apt trixie-pgdg main");
		expect(content).toContain("postgresql-client-16");
	});
});
