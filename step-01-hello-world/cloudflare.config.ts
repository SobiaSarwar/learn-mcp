import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Every bootcamp step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-01",
		// Fixes which version of the Workers runtime behaviour we get (a UTC date).
		compatibilityDate: "2026-12-25",
		entrypoint,
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
