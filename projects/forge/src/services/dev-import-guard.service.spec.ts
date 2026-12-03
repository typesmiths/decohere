import { resetMemfs } from "@decohere/testing";
import { Project, type WorkspaceOptions } from "@decohere/workspace";
import { vol } from "memfs";
import { afterEach, describe, expect, it } from "vitest";
import { Debug, Release, WorkspaceDefaults } from "../workspace.config.js";
import { DevImportGuard } from "./dev-import-guard.service.js";

function seedProject(
	name: string,
	dir: string,
	files: Record<string, string>,
	configuration: "debug" | "release" = "release",
	pkgOverrides: Record<string, unknown> = {},
): Project {
	const rootDir = "/ws";
	const pkg = {
		name,
		version: "1.0.0",
		main: "src/main.ts",
		...pkgOverrides,
	};
	const fsEntries: Record<string, string> = {
		[`${rootDir}/${dir}/package.json`]: JSON.stringify(pkg),
	};
	for (const [rel, content] of Object.entries(files)) {
		fsEntries[`${rootDir}/${dir}/${rel}`] = content;
	}
	vol.fromJSON(fsEntries);
	const config: WorkspaceOptions = {
		...WorkspaceDefaults,
		rootDir,
		configurations: [Debug, Release],
	};
	return new Project(name, { ...config, projectDir: dir }, configuration);
}

describe("DevImportGuard", () => {
	const guard = new DevImportGuard();

	afterEach(() => {
		resetMemfs();
	});

	it("identifies *.dev.* files and dev/ folders without false positives", () => {
		expect(guard.isDevOnlyPath("src/main.dev.ts")).toBe(true);
		expect(guard.isDevOnlyPath("src/auth/login.dev.tsx")).toBe(true);
		expect(guard.isDevOnlyPath("src/auth/login.dev.js")).toBe(true);
		expect(guard.isDevOnlyPath("src/auth/login.dev")).toBe(true);
		expect(guard.isDevOnlyPath("src/dev/seeder.ts")).toBe(true);
		expect(guard.isDevOnlyPath("dev/seeder.ts")).toBe(true);
		expect(guard.isDevOnlyPath("src/dev")).toBe(true);

		expect(guard.isDevOnlyPath("src/device.ts")).toBe(false);
		expect(guard.isDevOnlyPath("src/dev-utils.ts")).toBe(false);
		expect(guard.isDevOnlyPath("src/development/config.ts")).toBe(false);
		expect(guard.isDevOnlyPath("src/app.ts")).toBe(false);
	});

	it("excludes *.dev.ts and dev/** from Release getAllFiles() while keeping them in Debug", async () => {
		const files = {
			"src/main.ts": "export const prod = true;\n",
			"src/main.dev.ts": "export const dev = true;\n",
			"src/auth.dev.tsx": "export const devJsx = true;\n",
			"src/dev/seeder.ts": "export const seed = () => {};\n",
			"dev/helper.ts": "export const help = () => {};\n",
		};
		const releaseProject = seedProject("@app/club.api", "projects/club.api", files, "release");
		const debugProject = seedProject("@app/club.api", "projects/club.api", files, "debug");

		const releasePaths = (await releaseProject.getAllFiles())
			.map((f) => f.relativePath)
			.sort();
		const debugPaths = (await debugProject.getAllFiles()).map((f) => f.relativePath).sort();

		expect(releasePaths).toEqual(["src/main.ts"]);
		expect(debugPaths).toEqual([
			"dev/helper.ts",
			"src/auth.dev.tsx",
			"src/dev/seeder.ts",
			"src/main.dev.ts",
			"src/main.ts",
		]);
	});

	it("passes release check when only dev files import other dev files", async () => {
		const project = seedProject("@app/club.api", "projects/club.api", {
			"src/app.ts": 'export const app = "prod";\n',
			"src/main.ts": 'import { app } from "./app.js";\nexport default app;\n',
			"src/main.dev.ts":
				'import { app } from "./app.js";\nimport { seed } from "./dev/seed.js";\nexport default { app, seed };\n',
			"src/dev/seed.ts": "export const seed = () => {};\n",
		});

		await expect(guard.checkProjects([project])).resolves.toBeUndefined();
	});

	it("fails release check on static, type-only, side-effect, re-export, directory, and dynamic imports of dev files", async () => {
		const project = seedProject("@app/club.api", "projects/club.api", {
			"src/static.ts": 'import { a } from "./auth.dev.js";\nexport { a };\n',
			"src/type-only.ts":
				'import type { DevCfg } from "./cfg.dev.js";\nexport type T = DevCfg;\n',
			"src/side-effect.ts": 'import "./setup.dev.js";\n',
			"src/reexport.ts": 'export { seed } from "./dev/seed.js";\n',
			"src/reexport-type.ts": 'export type { DevCfg } from "./cfg.dev.js";\n',
			"src/barrel.ts": 'import { x } from "./dev";\nexport { x };\n',
			"src/dynamic.ts": 'export const load = () => import("./dev/fake-email.js");\n',
			"src/auth.dev.ts": "export const a = 1;\n",
			"src/cfg.dev.ts": "export type DevCfg = { ok: boolean };\n",
			"src/setup.dev.ts": "export {};\n",
			"src/dev/seed.ts": "export const seed = () => {};\n",
			"src/dev/index.ts": "export const x = 1;\n",
			"src/dev/fake-email.ts": "export const send = () => {};\n",
		});

		let message = "";
		try {
			await guard.checkProjects([project]);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		expect(message).toContain("Release build cannot import dev-only files:");
		expect(message).toContain('src/static.ts imports "./auth.dev.js"');
		expect(message).toContain('src/type-only.ts imports "./cfg.dev.js"');
		expect(message).toContain('src/side-effect.ts imports "./setup.dev.js"');
		expect(message).toContain('src/reexport.ts imports "./dev/seed.js"');
		expect(message).toContain('src/reexport-type.ts imports "./cfg.dev.js"');
		expect(message).toContain('src/barrel.ts imports "./dev"');
		expect(message).toContain('src/dynamic.ts imports "./dev/fake-email.js"');
	});

	it("fails release check on cross-package imports targeting another workspace package's dev files", async () => {
		const domain = seedProject(
			"@app/club.domain",
			"projects/club.domain",
			{
				"src/index.ts": "export const ok = true;\n",
				"src/dev/seeder.ts": "export const seed = () => {};\n",
			},
			"release",
			{
				main: "src/index.ts",
				exports: {
					".": "./es6/src/index.js",
					"./dev-tools": "./es6/src/dev/seeder.js",
				},
			},
		);
		const api = seedProject("@app/club.api", "projects/club.api", {
			"src/app.ts": [
				'import { ok } from "@app/club.domain";',
				'import { seed } from "@app/club.domain/dev/seeder";',
				'import { seed as s2 } from "@app/club.domain/dev-tools";',
				"export { ok, seed, s2 };",
			].join("\n"),
		});

		let message = "";
		try {
			await guard.checkProjects([api, domain]);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		expect(message).toContain('src/app.ts imports "@app/club.domain/dev/seeder"');
		expect(message).toContain('src/app.ts imports "@app/club.domain/dev-tools"');
		expect(message).not.toContain('imports "@app/club.domain"');
	});

	it("skips projects under debug configuration", async () => {
		const project = seedProject(
			"@app/club.api",
			"projects/club.api",
			{
				"src/app.ts": 'import { seed } from "./dev/seed.js";\nexport { seed };\n',
				"src/dev/seed.ts": "export const seed = () => {};\n",
			},
			"debug",
		);

		await expect(guard.checkProjects([project])).resolves.toBeUndefined();
	});
});
