import { vol } from "memfs";

vol.writeFileSync("/custom-slice-billing-booted", "1");

export default {
	async [Symbol.asyncDispose]() {},
};
