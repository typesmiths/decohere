import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LogEntry, scribe } from "./index.js";
import { CaptureAdapter } from "./testing/index.js";

describe("scribe.enrich", () => {
	const KEY = "test.request";
	let capture: CaptureAdapter;
	let current: Record<string, unknown> | undefined;
	let remove: () => void;
	const enricher = () => current;

	beforeEach(() => {
		capture = new CaptureAdapter();
		scribe.configure({ adapter: capture, options: { logLevel: "info" } });
		current = undefined;
		remove = scribe.enrich(KEY, enricher);
	});

	afterEach(() => {
		remove();
	});

	it("adds the enricher's fields to every line while it returns them", () => {
		const log = scribe.logger("Orders");

		current = { requestId: "r-1" };
		log.info("inside");
		current = undefined;
		log.info("outside");

		expect(capture.entries.map((entry) => entry.fields)).toEqual([{ requestId: "r-1" }, {}]);
	});

	it("lets a child's own fields win over the enricher's", () => {
		current = { requestId: "r-1", job: "from-enricher" };

		scribe.logger("Orders").child({ job: "sync" }).info("child");

		expect(capture.entries[0]?.fields).toEqual({ requestId: "r-1", job: "sync" });
	});

	it("keeps working after a later configure", () => {
		const log = scribe.logger("Orders");
		const next = new CaptureAdapter();
		scribe.configure({ adapter: next, options: { logLevel: "info" } });

		current = { requestId: "r-2" };
		log.info("after");

		expect(next.entries[0]?.fields).toEqual({ requestId: "r-2" });
	});

	it("hands the tap the same fields", () => {
		const tapped: LogEntry[] = [];
		scribe.configure({ adapter: capture, tap: (entry) => tapped.push(entry) });

		current = { requestId: "r-3" };
		scribe.logger("Orders").warn("tapped");

		expect(tapped[0]?.fields).toEqual({ requestId: "r-3" });
	});

	it("replaces an existing enricher under the same key without stacking, and stops when removed", () => {
		const first = vi.fn(() => ({ requestId: "first" }));
		const second = vi.fn(() => ({ requestId: "second" }));

		scribe.enrich(KEY, first);
		const removeSecond = scribe.enrich(KEY, second);
		try {
			scribe.logger("Orders").info("replaced");
			expect(first).not.toHaveBeenCalled();
			expect(second).toHaveBeenCalledTimes(1);
			expect(capture.entries[0]?.fields).toEqual({ requestId: "second" });
		} finally {
			removeSecond();
		}

		scribe.logger("Orders").info("removed");
		expect(capture.entries[1]?.fields).toEqual({});
	});

	it("ignores an old remover once the key has been replaced", () => {
		const removeReplacement = scribe.enrich(KEY, () => ({ requestId: "replacement" }));
		try {
			remove();
			scribe.logger("Orders").info("still active");
			expect(capture.entries[0]?.fields).toEqual({ requestId: "replacement" });
		} finally {
			removeReplacement();
		}
	});

	it("supports symbol keys alongside string keys", () => {
		const sym = Symbol("tenant");
		const removeSymbol = scribe.enrich(sym, () => ({ tenantId: "t-9" }));
		try {
			current = { requestId: "r-5" };
			scribe.logger("Orders").info("both");
			expect(capture.entries[0]?.fields).toEqual({ requestId: "r-5", tenantId: "t-9" });
		} finally {
			removeSymbol();
		}
	});
});
