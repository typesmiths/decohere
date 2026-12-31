import { vol } from "memfs";
import { seedLabel } from "./dev/seeder.js";

vol.writeFileSync(
	"/dev-entry-observed.json",
	JSON.stringify({ entry: "main.dev.ts", seedLabel }),
);

export default {
	async [Symbol.asyncDispose]() {},
};
