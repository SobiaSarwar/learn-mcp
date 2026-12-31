// Used only by "npm run auth:generate -- --output <file>", which writes the SQL for the sign-in
// tables. The command line can't open D1, so it gets an empty SQLite database
// in memory: enough to work out the tables, because D1 is SQLite too.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/auth.ts";

export const auth = betterAuth({
	...authOptions(
		{ origin: "http://localhost:8787", secret: "only-for-generating-the-tables-not-a-real-secret" },
		() => {
			throw new Error("There is no D1 database on the command line");
		},
	),
	database: new DatabaseSync(":memory:"),
});
