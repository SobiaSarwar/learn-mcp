import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Every bootcamp step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-02",
		// Fixes which version of the Workers runtime behaviour we get (a UTC date).
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// The shared notebook: every copy of the Worker reads and writes the same notes.
			NOTES: bindings.kv({ id: "407b81832f50441990fe01cae16df38f" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
