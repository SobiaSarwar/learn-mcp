import type { D1Migration } from "cloudflare:test";
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: Array<D1Migration>;
		}
	}
}

// Gives the tests' own database the same tables as the real one.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
