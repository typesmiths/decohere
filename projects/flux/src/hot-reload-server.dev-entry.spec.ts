import { DefaultConfigurations, WorkspaceDefaults } from "@decohere/forge";
import { PackageJson, Workspace } from "@decohere/workspace";
import { vol } from "memfs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("fs");
vi.mock("node:fs");

import { HotReloadServer } from "./hot-reload-server.js";
import { ServeCommand } from "./serve.command.js";

const fixturesDir = new URL("../tests/__fixtures__/hmr-dev-entry", import.meta.url).pathname;
const packageJsonPath = `${fixturesDir}/package.json`;
const mainPath = `${fixturesDir}/src/main.ts`;
const mainDevPath = `${fixturesDir}/src/main.dev.ts`;
const seederPath = `${fixturesDir}/src/dev/seeder.ts`;

function makeWorkspace() {
	return new Workspace({
		config: {
			...WorkspaceDefaults,
			rootDir: fixturesDir,
			configurations: DefaultConfigurations,
		},
		projects: [
			{
				name: "@app/club.api",
				config: {
					...WorkspaceDefaults,
					rootDir: fixturesDir,
					projectDir: ".",
					configurations: DefaultConfigurations,
					packageJson: new PackageJson({ name: "@app/club.api", main: "src/main.ts" }),
				},
			},
		],
	});
}

async function seedFromDisk() {
	const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
	vol.fromJSON({
		[packageJsonPath]: realFs.readFileSync(packageJsonPath, "utf8") as string,
		[mainPath]: realFs.readFileSync(mainPath, "utf8") as string,
		[mainDevPath]: realFs.readFileSync(mainDevPath, "utf8") as string,
		[seederPath]: realFs.readFileSync(seederPath, "utf8") as string,
	});
}

function readObserved(): Record<string, unknown> {
	return JSON.parse(vol.readFileSync("/dev-entry-observed.json", "utf8") as string);
}

function nextReboot(server: HotReloadServer, ms = 3000): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("reboot did not fire")), ms);
		server.once("reboot", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

describe("HotReloadServer dev entrypoint (main.dev.ts)", () => {
	let server: HotReloadServer | undefined;

	afterEach(async () => {
		await server?.dispose();
		server = undefined;
		vol.reset();
	});

	it("boots main.dev.ts automatically when present beside main.ts", async () => {
		await seedFromDisk();

		server = new HotReloadServer();
		await server.start({
			workspace: makeWorkspace(),
			buildConfig: "debug",
			rebootDebounceMs: 20,
		});

		expect(readObserved()).toEqual({ entry: "main.dev.ts", seedLabel: "local-seed-v1" });
	});

	it("boots main.ts when dev is false (--no-dev)", async () => {
		await seedFromDisk();

		server = new HotReloadServer();
		await server.start({
			workspace: makeWorkspace(),
			buildConfig: "debug",
			dev: false,
			rebootDebounceMs: 20,
		});

		expect(readObserved()).toEqual({ entry: "main.ts" });
	});

	it("boots main.ts under release configuration where main.dev.ts is excluded", async () => {
		await seedFromDisk();

		server = new HotReloadServer();
		await server.start({
			workspace: makeWorkspace(),
			buildConfig: "release",
			rebootDebounceMs: 20,
		});

		expect(readObserved()).toEqual({ entry: "main.ts" });
	});

	it("reboots main.dev.ts on HMR changes to a dev-only dependency", async () => {
		await seedFromDisk();

		server = new HotReloadServer();
		await server.start({
			workspace: makeWorkspace(),
			buildConfig: "debug",
			rebootDebounceMs: 20,
		});
		expect(readObserved()).toEqual({ entry: "main.dev.ts", seedLabel: "local-seed-v1" });

		const rebooted = nextReboot(server);
		vol.writeFileSync(seederPath, `export const seedLabel = "local-seed-v2";`);
		await rebooted;

		expect(readObserved()).toEqual({ entry: "main.dev.ts", seedLabel: "local-seed-v2" });
	});

	it("parses --no-dev on ServeCommand (defaults dev to true, false when passed)", () => {
		const defaultCmd = new ServeCommand("serve");
		defaultCmd.parse(["node", "serve"]);
		expect(defaultCmd.opts().dev).toBe(true);

		const noDevCmd = new ServeCommand("serve");
		noDevCmd.parse(["node", "serve", "--no-dev"]);
		expect(noDevCmd.opts().dev).toBe(false);
	});
});
