import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Every bootcamp step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-03",
		// Fixes which version of the Workers runtime behaviour we get (a UTC date).
		compatibilityDate: "2026-12-30",
		entrypoint,
		env: {
			// The shared notebook: every copy of the Worker reads and writes the same notes.
			NOTES: bindings.kv({ id: "a260f4e7a1104899a778f2c630dd4b2f" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
