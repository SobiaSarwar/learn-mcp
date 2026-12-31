import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Every bootcamp step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-04",
		// Fixes which version of the Workers runtime behaviour we get (a UTC date).
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			// Everyone's notes. Each key starts with the company and the person it belongs to.
			NOTES: bindings.kv({ id: "3532d589bc0a4f08bd133a944dfaadce" }),
			// Sign-in data only: people, sessions and companies. Notes stay in NOTES.
			DB: bindings.d1({ id: "74c52a52-eeb9-42e2-90d1-4eaa88763cb3" }),
			// This server's own public address. It goes into every token.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.sobia-builds.workers.dev"),
			// Protects sign-in. Set by hand online, and in .dev.vars on this computer.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
