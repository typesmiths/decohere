import path from "node:path";
import { injectable } from "@decohere/crucible/decorators";
import { io } from "@decohere/core/io";
import type { Project } from "@decohere/workspace";
import ts from "typescript";
import { ForgeError } from "../errors.js";
import { type ReleaseExports, releaseExports } from "../packaging/release-exports.js";
import { DEV_ONLY_IGNORE } from "../workspace.config.js";

export type DevImportViolation = {
	readonly project: string;
	readonly file: string;
	readonly specifier: string;
};

type WorkspaceTarget = {
	readonly project: Project;
	readonly exports: ReleaseExports;
};

/** Matches a `dev` path segment (`dev/foo`, `src/dev/foo`, `src/dev`). */
const DEV_SEGMENT = /(^|\/)dev(\/|$)/;

/** Matches a `*.dev` stem with any JS/TS extension or no extension (`main.dev.ts`, `auth.dev.js`, `auth.dev`). */
const DEV_FILE = /(^|\/)[^/]+\.dev(?:\.(?:[cm]?[jt]sx?))?$/;

/** Matches a package name (`@scope/pkg` or `pkg`) at the start of a bare specifier. */
const PACKAGE_NAME = /^(?:@[^/]+\/[^/]+|[^/]+)/;

/**
 * Prevents shipped (release) code from importing dev-only files (`*.dev.ts`, `*.dev.tsx`,
 * `dev/**`). Runs during release builds and typechecks so accidental leaks fail at compile time.
 */
@injectable()
export class DevImportGuard {
	/** True when `filePath` (relative or subpath) names a dev-only file or sits under a `dev/` folder. */
	public isDevOnlyPath(filePath: string): boolean {
		const normalized = filePath
			.replaceAll("\\", "/")
			.replace(/^(?:\.\.\/)+/, "")
			.replace(/^\.\//, "")
			.replace(/\/+$/, "");
		if (normalized === "") {
			return false;
		}
		return DEV_SEGMENT.test(normalized) || DEV_FILE.test(normalized);
	}

	/** True when this project's active configuration excludes dev-only files (e.g. `release`). */
	public excludesDevFiles(project: Project): boolean {
		const ignored = project.ignore;
		return DEV_ONLY_IGNORE.some((pattern) => ignored.includes(pattern));
	}

	/**
	 * Scans shipped source files in `projects` whose active configuration excludes dev-only files.
	 * Throws a {@link ForgeError} listing every violation when any shipped file imports a dev-only target.
	 */
	public async checkProjects(
		projects: readonly Project[],
		allWorkspaceProjects: readonly Project[] = projects,
	): Promise<void> {
		const checked = projects.filter((project) => this.excludesDevFiles(project));
		if (checked.length === 0) {
			return;
		}

		const workspaceTargets = new Map<string, WorkspaceTarget>(
			await Promise.all(
				allWorkspaceProjects.map(async (project): Promise<[string, WorkspaceTarget]> => {
					const pkg = await project.getPackageJson().catch(() => undefined);
					const exports = pkg == null ? {} : releaseExports.build(pkg);
					return [project.name, { project, exports }];
				}),
			),
		);

		const violations = (
			await Promise.all(
				checked.map((project) => this.findProjectViolations(project, workspaceTargets)),
			)
		).flat();

		if (violations.length === 0) {
			return;
		}

		violations.sort(
			(a, b) =>
				a.project.localeCompare(b.project) ||
				a.file.localeCompare(b.file) ||
				a.specifier.localeCompare(b.specifier),
		);
		const lines = violations.map(
			(v) => `  - ${v.project}: ${v.file} imports "${v.specifier}"`,
		);
		throw new ForgeError(
			`Release build cannot import dev-only files:\n${lines.join("\n")}\n` +
				"Move dev-only wiring into a *.dev.ts entrypoint (such as src/main.dev.ts) or a dev/ folder.",
		);
	}

	private async findProjectViolations(
		project: Project,
		workspaceTargets: ReadonlyMap<string, WorkspaceTarget>,
	): Promise<DevImportViolation[]> {
		const files = await project.getAllFiles();
		const perFile = await Promise.all(
			files.map(async (file): Promise<DevImportViolation[]> => {
				const contents = await io.readFile(file.fullPath);
				const specifiers = this.extractSpecifiers(contents);
				const found: DevImportViolation[] = [];
				for (const specifier of specifiers) {
					if (this.isDevOnlyImport(specifier, file.fullPath, project, workspaceTargets)) {
						found.push({
							project: project.name,
							file: file.relativePath.replaceAll("\\", "/"),
							specifier,
						});
					}
				}
				return found;
			}),
		);
		return perFile.flat();
	}

	private extractSpecifiers(contents: string): string[] {
		const info = ts.preProcessFile(contents, true, true);
		const seen = new Set<string>();
		for (const file of info.importedFiles) {
			seen.add(file.fileName);
		}
		return [...seen];
	}

	private isDevOnlyImport(
		specifier: string,
		importerFullPath: string,
		importerProject: Project,
		workspaceTargets: ReadonlyMap<string, WorkspaceTarget>,
	): boolean {
		if (specifier.startsWith(".")) {
			const targetAbs = path.resolve(path.dirname(importerFullPath), specifier);
			const rel = path.relative(importerProject.projectRoot, targetAbs);
			return this.isDevOnlyPath(rel);
		}

		if (specifier.startsWith("node:")) {
			return false;
		}

		const pkgName = PACKAGE_NAME.exec(specifier)?.[0];
		if (pkgName == null) {
			return false;
		}
		const target = workspaceTargets.get(pkgName);
		if (target == null) {
			return false;
		}

		const subpath = specifier.slice(pkgName.length);
		if (subpath !== "" && this.isDevOnlyPath(subpath.replace(/^\//, ""))) {
			return true;
		}

		const resolvedTarget = releaseExports.resolve(target.exports, subpath);
		if (resolvedTarget == null) {
			return false;
		}
		return this.isDevOnlyPath(resolvedTarget.replace(/^\.\/es6\//, ""));
	}
}
