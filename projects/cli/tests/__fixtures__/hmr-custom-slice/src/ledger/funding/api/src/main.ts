import { vol } from "memfs";

vol.writeFileSync("/custom-slice-api-booted", "1");

export default {
	async [Symbol.asyncDispose]() {},
};
