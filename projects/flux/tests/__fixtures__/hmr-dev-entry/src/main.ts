import { vol } from "memfs";

vol.writeFileSync("/dev-entry-observed.json", JSON.stringify({ entry: "main.ts" }));

export default {
	async [Symbol.asyncDispose]() {},
};
