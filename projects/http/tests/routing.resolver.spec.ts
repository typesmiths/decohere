import { describe, expect, it } from "vitest";
import { ServiceContainerBuilder } from "@decohere/crucible";
import { Builder } from "@decohere/core/hosting";
import { FastifyProvider } from "@decohere/http-fastify";
import axios from "axios";
import { http } from "../src/http/http.plugin.js";
import { HttpRequest, TransformError, ValidationError } from "../src/routing/http.types.js";
import { Controller, Field, Post, Request } from "../src/routing/index.js";
import { BooleanPipe, DatePipe, JsonPipe, NumberPipe } from "../src/routing/pipes/pipes.js";
import { RouteArgumentResolve } from "../src/routing/services/route-argument-resolver.js";
import { startTestApp } from "../src/testing/index.js";

describe("BooleanPipe", () => {
	const pipe = new BooleanPipe();

	it("converts query-shaped strings including 1 / 0", () => {
		expect(pipe.transform("true")).toBe(true);
		expect(pipe.transform("FALSE")).toBe(false);
		expect(pipe.transform("1")).toBe(true);
		expect(pipe.transform("0")).toBe(false);
		expect(pipe.transform(1)).toBe(true);
		expect(pipe.transform(0)).toBe(false);
	});

	it("throws ValidationError for unrecognised values", () => {
		expect(() => pipe.transform("yes")).toThrow(ValidationError);
	});
});

describe("NumberPipe", () => {
	const pipe = new NumberPipe();

	it("throws ValidationError for non-numeric strings", () => {
		expect(() => pipe.transform("abc")).toThrow(ValidationError);
	});
});

describe("DatePipe", () => {
	const pipe = new DatePipe();

	it("converts an ISO date string to Date", () => {
		const result = pipe.transform("2024-01-15T00:00:00.000Z");
		expect(result).toBeInstanceOf(Date);
		expect(result.getFullYear()).toBe(2024);
	});

	it("throws ValidationError for an invalid or empty date string", () => {
		expect(() => pipe.transform("not-a-date")).toThrow(ValidationError);
		expect(() => pipe.transform("")).toThrow(ValidationError);
		expect(() => pipe.transform("   ")).toThrow(ValidationError);
	});
});

describe("JsonPipe", () => {
	const pipe = new JsonPipe();

	it("throws TransformError for invalid JSON", () => {
		expect(() => pipe.transform("not json")).toThrow(TransformError);
	});

	it("passes already-parsed objects and arrays through unchanged", () => {
		const obj = { slots: 3 };
		const arr = ["a", "b"];
		expect(pipe.transform(obj)).toBe(obj);
		expect(pipe.transform(arr)).toBe(arr);
	});
});

describe("RouteArgumentResolve", () => {
	const resolver = new RouteArgumentResolve();

	it("passes fieldMap types into JsonPipe so Date fields revive", () => {
		const iso = "2024-03-01T00:00:00.000Z";
		const request = new HttpRequest({
			requestId: "r1",
			method: "GET",
			url: "/",
			params: {},
			query: { payload: JSON.stringify({ birthday: iso }) },
			body: {},
		});
		const args = resolver.resolveArguments(request, [
			{
				argumentIndex: 0,
				argumentType: String,
				argumentLocation: "query",
				mappingKey: "payload",
				pipes: [JsonPipe],
				fieldMap: new Map([
					[
						"birthday",
						{
							fieldKey: "birthday",
							fieldType: Date,
							mappingKey: "birthday",
							fieldLocation: "query" as const,
							pipes: [],
						},
					],
				]),
			},
		]);
		expect((args[0] as { birthday: Date }).birthday).toBeInstanceOf(Date);
		expect((args[0] as { birthday: Date }).birthday.toISOString()).toBe(iso);
	});

	it("keeps object and array body fields unchanged when @Field emits Object/Array design:type", async () => {
		@Request("body")
		class RunRequest {
			@Field()
			public params!: Record<string, number>;

			@Field()
			public tags!: string[];
		}

		@Controller({ prefix: "/runs" })
		class RunController {
			@Post()
			public create(body: RunRequest) {
				return { params: body.params, tags: body.tags };
			}
		}

		await using app = await Builder.create(new ServiceContainerBuilder())
			.use(http(FastifyProvider, { accessLog: false, controllers: [RunController] }))
			.build();
		const { baseUrl } = await startTestApp(app);

		const response = await axios.post(`${baseUrl}/runs`, {
			params: { slots: 3 },
			tags: ["fast", "live"],
		});

		expect(response.status).toBe(200);
		expect(response.data).toEqual({
			params: { slots: 3 },
			tags: ["fast", "live"],
		});
	});
});
