/**
 * Directory-slice helpers for `flux serve <dir>…` — classify workspace packages as
 * Flux apps, Nixpacks-style script deferrals, or libraries to skip.
 */

import { projectScripts } from "@decohere/workspace";

export type SliceProjectView = {
	readonly name: string;
	/** Relative project dir from workspace root (e.g. `projects/funding/api`). */
	readonly projectDirectory: string;
	readonly main: string;
	readonly scripts: Record<string, string>;
};

export type SliceKind = "flux" | "defer" | "skip";

export type ClassifiedSlice = {
	readonly flux: SliceProjectView[];
	readonly defer: SliceProjectView[];
	readonly skip: SliceProjectView[];
};

/** Preferred package scripts for foreign toolchains (Nixpacks-style). */
export const DEFER_SCRIPT_CANDIDATES = ["dev", "serve"] as const;

function cleanSliceToken(slice: string): string {
	const trimmed = slice
		.replaceAll("\\", "/")
		.replace(/^(?:\.\/)+/, "")
		.replace(/\/+$/, "");
	if (trimmed === "" || trimmed === ".") {
		throw new Error("Slice directory must be a non-empty path");
	}
	return trimmed;
}

/**
 * Normalize a CLI slice token under `projectRoot` (default `"projects"`) without a trailing slash.
 * `funding` and `projects/funding` both become `projects/funding`; with `projectRoot = "src/ledger"`,
 * `funding` and `src/ledger/funding` both become `src/ledger/funding`.
 */
export function normalizeSlicePrefix(slice: string, projectRoot = "projects"): string {
	const trimmed = cleanSliceToken(slice);
	const root = projectRoot
		.replaceAll("\\", "/")
		.replace(/^(?:\.\/)+/, "")
		.replace(/\/+$/, "");
	if (root === "" || trimmed === root || trimmed.startsWith(`${root}/`)) {
		return trimmed;
	}
	return `${root}/${trimmed}`;
}

/**
 * True when `projectDirectory` belongs to the slice token.
 *
 * Matches:
 * - nested: `projects/funding`, `projects/funding/api`
 * - flat dotted package dirs: `projects/funding.web` for token `funding`
 *
 * Does not match siblings that only share a string prefix (`funding` vs `funding-fee.api`).
 */
export function isUnderSlice(projectDirectory: string, slicePrefix: string): boolean {
	const dir = projectDirectory.replaceAll("\\", "/").replace(/\/+$/, "");
	const prefix = slicePrefix.replaceAll("\\", "/").replace(/\/+$/, "");
	if (dir === prefix || dir.startsWith(`${prefix}/`)) {
		return true;
	}
	// Flat monorepo packages: <root>/<module>.<role>
	return dir.startsWith(`${prefix}.`);
}

export function projectsInSlice(
	projects: readonly SliceProjectView[],
	slice: string,
	projectRoots: readonly string[] = ["projects"],
): SliceProjectView[] {
	const trimmed = cleanSliceToken(slice);
	const prefixes = new Set<string>([
		trimmed,
		...projectRoots.map((root) => normalizeSlicePrefix(trimmed, root)),
	]);
	return projects.filter((p) => {
		for (const prefix of prefixes) {
			if (isUnderSlice(p.projectDirectory, prefix)) {
				return true;
			}
		}
		return false;
	});
}

/** Union of packages under any of the slice tokens (deduped by package name). */
export function projectsInSlices(
	projects: readonly SliceProjectView[],
	slices: readonly string[],
	projectRoots: readonly string[] = ["projects"],
): SliceProjectView[] {
	const byName = new Map<string, SliceProjectView>();
	for (const slice of slices) {
		for (const project of projectsInSlice(projects, slice, projectRoots)) {
			byName.set(project.name, project);
		}
	}
	return [...byName.values()];
}

/**
 * The project's own serve script, `dev` before `serve`, by the rule forge uses for `build`: one
 * that calls flux (or another Decohere tool) stays with Flux.
 */
export function resolveDeferScript(scripts: Record<string, string>): string | undefined {
	return DEFER_SCRIPT_CANDIDATES.find((name) => projectScripts.getOwn(scripts, name) != null);
}

/** Convention: Flux Node apps use `main` ending in `main.ts` / `main.tsx`. */
export function isFluxAppMain(main: string): boolean {
	const normalized = main.replaceAll("\\", "/");
	return /(^|\/)main\.tsx?$/.test(normalized);
}

/**
 * Classify one package. Foreign serve scripts win over `main.ts` (Vite apps
 * often have a main entry but must not be HMR-booted by Flux).
 */
export function classifySliceProject(project: SliceProjectView): SliceKind {
	if (resolveDeferScript(project.scripts) != null) {
		return "defer";
	}
	if (isFluxAppMain(project.main)) {
		return "flux";
	}
	return "skip";
}

export function classifySliceProjects(
	projects: readonly SliceProjectView[],
	slices: string | readonly string[],
	projectRoots: readonly string[] = ["projects"],
): ClassifiedSlice {
	const tokens = typeof slices === "string" ? [slices] : [...slices];
	const inSlice = projectsInSlices(projects, tokens, projectRoots);
	const flux: SliceProjectView[] = [];
	const defer: SliceProjectView[] = [];
	const skip: SliceProjectView[] = [];
	for (const project of inSlice) {
		const kind = classifySliceProject(project);
		if (kind === "flux") {
			flux.push(project);
		} else if (kind === "defer") {
			defer.push(project);
		} else {
			skip.push(project);
		}
	}
	return { flux, defer, skip };
}
