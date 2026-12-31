import { resetMemfs } from "@decohere/testing";
import { PackageJson, Workspace } from "@decohere/workspace";
import { vol } from "memfs";
import { afterEach, describe, expect, it } from "vitest";
import { FileWriterService } from "../services/file-writer.service.js";
import { SwcTranspiler } from "../services/swc-transpiler.js";
import { TypeEmitter } from "../services/type-emitter.js";
import { DefaultConfigurations, WorkspaceDefaults } from "../workspace.config.js";
import { Build } from "./build.action.js";
import { TypeCheck } from "./typecheck.action.js";

function makeWorkspace(files: Record<string, string>): Workspace {
	const rootDir = "/ws";
	const pkg = {
		name: "@app/club.api",
		version: "1.0.0",
		main: "src/main.ts",
	};
	const entries: Record<string, string> = {
		[`${rootDir}/package.json`]: JSON.stringify({ name: "ws", version: "1.0.0" }),
		[`${rootDir}/projects/club.api/tsconfig.json`]: JSON.stringify({
			include: ["src/**/*"],
			compilerOptions: {
				target: "ES2022",
				module: "NodeNext",
				moduleResolution: "NodeNext",
				strict: true,
				noLib: true,
			},
		}),
		[`${rootDir}/projects/club.api/package.json`]: JSON.stringify(pkg),
	};
	for (const [rel, content] of Object.entries(files)) {
		entries[`${rootDir}/projects/club.api/${rel}`] = content;
	}
	vol.fromJSON(entries);

	return new Workspace({
		config: {
			...WorkspaceDefaults,
			rootDir,
			configurations: DefaultConfigurations,
		},
		projects: [
			{
				name: "@app/club.api",
				config: {
					...WorkspaceDefaults,
					rootDir,
					projectDir: "projects/club.api",
					configurations: DefaultConfigurations,
					packageJson: new PackageJson(pkg),
				},
			},
		],
	});
}

describe("dev-only code in forge build and typecheck", () => {
	afterEach(() => {
		resetMemfs();
	});

	it("excludes *.dev.ts and dev/** from release output while compiling them in debug", async () => {
		const workspace = makeWorkspace({
			"src/app.ts": 'export const mode = "prod";\n',
			"src/main.ts": 'import { mode } from "./app.js";\nexport default mode;\n',
			"src/main.dev.ts":
				'import { mode } from "./app.js";\nimport { seed } from "./dev/seeder.js";\nexport default { mode, seed };\n',
			"src/dev/seeder.ts": 'export const seed = () => "seeded";\n',
		});

		const releaseBuild = new Build(
			workspace,
			[new SwcTranspiler(), new TypeEmitter()],
			new FileWriterService(),
		);
		await releaseBuild.run({ configuration: "release", file: "" });

		expect(vol.existsSync("/ws/dist/release/projects/club.api/es6/src/main.js")).toBe(true);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/es6/src/app.js")).toBe(true);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/types/src/main.d.ts")).toBe(
			true,
		);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/es6/src/main.dev.js")).toBe(
			false,
		);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/es6/src/dev/seeder.js")).toBe(
			false,
		);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/types/src/main.dev.d.ts")).toBe(
			false,
		);
		expect(
			vol.existsSync("/ws/dist/release/projects/club.api/types/src/dev/seeder.d.ts"),
		).toBe(false);

		const debugBuild = new Build(workspace, [new SwcTranspiler()], new FileWriterService());
		await debugBuild.run({ configuration: "debug", file: "" });

		const debugOut = workspace.getProjects("debug")[0].getOutDir("es6");
		expect(vol.existsSync(`${debugOut}/src/main.dev.js`)).toBe(true);
		expect(vol.existsSync(`${debugOut}/src/dev/seeder.js`)).toBe(true);
	});

	it("fails forge build --configuration release before emitting when shipped code imports a dev file", async () => {
		const workspace = makeWorkspace({
			"src/app.ts": 'import { seed } from "./dev/seeder.js";\nexport const run = seed;\n',
			"src/main.ts": 'import { run } from "./app.js";\nexport default run;\n',
			"src/dev/seeder.ts": 'export const seed = () => "seeded";\n',
		});

		const build = new Build(
			workspace,
			[new SwcTranspiler(), new TypeEmitter()],
			new FileWriterService(),
		);

		await expect(build.run({ configuration: "release", file: "" })).rejects.toThrow(
			/Release build cannot import dev-only files[\s\S]*src\/app\.ts imports "\.\/dev\/seeder\.js"/,
		);
		expect(vol.existsSync("/ws/dist/release/projects/club.api/es6/src/main.js")).toBe(false);
	});

	it("fails forge typecheck --configuration release on a dev import while debug typecheck allows it", async () => {
		const workspace = makeWorkspace({
			"src/globals.ts": [
				"declare global {",
				"\tinterface Array<T> {}",
				"\tinterface Boolean {}",
				"\tinterface CallableFunction {}",
				"\tinterface Function {}",
				"\tinterface IArguments {}",
				"\tinterface NewableFunction {}",
				"\tinterface Number {}",
				"\tinterface Object {}",
				"\tinterface RegExp {}",
				"\tinterface String {}",
				"}",
				"export {};",
			].join("\n"),
			"src/app.ts": 'import { login } from "./auth.dev.js";\nexport const fn = login;\n',
			"src/main.ts": 'import { fn } from "./app.js";\nexport default fn;\n',
			"src/auth.dev.ts": 'export const login = () => "dev-user";\n',
		});

		const typecheck = new TypeCheck(workspace, new TypeEmitter());

		await expect(typecheck.run({ configuration: "release" })).rejects.toThrow(
			/Release build cannot import dev-only files[\s\S]*src\/app\.ts imports "\.\/auth\.dev\.js"/,
		);
		await expect(typecheck.run({ configuration: "debug" })).resolves.toBeDefined();
	});
});
