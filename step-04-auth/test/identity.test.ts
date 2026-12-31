import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { COMPANY_CLAIM, createAuth } from "../src/auth.ts";
import { connect, newBrowser, ORIGIN } from "./sign-in.ts";

const PROTOCOL_VERSION = "2026-07-28";

// The fields of a token that a test changes.
type Changes = Record<string, string | number | undefined>;

function callMcp(
	token: string | null,
	method: string,
	name?: string,
	args?: Record<string, string>,
) {
	const headers = new Headers({
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
	});
	if (name !== undefined) {
		headers.set("Mcp-Name", name);
	}
	if (token !== null) {
		headers.set("Authorization", `Bearer ${token}`);
	}
	return exports.default.fetch(`${ORIGIN}/mcp`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: {
				name,
				arguments: args,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

function callTool(token: string | null, name: string, args: Record<string, string> = {}) {
	return callMcp(token, "tools/call", name, args);
}

// Makes a token with the server's own key, so that only the changed part can be
// the reason why it is refused.
async function makeToken(userId: string, changes: Changes = {}): Promise<string> {
	const auth = createAuth({ origin: ORIGIN, secret: env.BETTER_AUTH_SECRET }, env.DB);
	const now = Math.floor(Date.now() / 1000);
	const { token } = await auth.api.signJWT({
		body: {
			payload: {
				iss: `${ORIGIN}/api/auth`,
				aud: `${ORIGIN}/mcp`,
				sub: userId,
				azp: "test-app",
				scope: "notes",
				iat: now,
				exp: now + 60,
				[COMPANY_CLAIM]: `personal-${userId}`,
				...changes,
			},
		},
	});
	return token;
}

function expectDirections(response: Response) {
	expect(response.status).toBe(401);
	expect(response.headers.get("WWW-Authenticate")).toContain(
		`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
	);
}

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM rateLimit").run();
});

afterEach(() => {
	vi.restoreAllMocks();
});

it("refuses a request without a token and says where to sign in", async () => {
	const response = await callTool(null, "list_notes");
	expectDirections(response);
	expect(response.headers.get("WWW-Authenticate")).toContain('scope="notes"');
	// The directions lead to a real page that names our sign-in server.
	const [, address = ""] =
		/resource_metadata="([^"]+)"/.exec(response.headers.get("WWW-Authenticate") ?? "") ?? [];
	const directions = await exports.default.fetch(address);
	expect(await directions.json()).toMatchObject({
		authorization_servers: [`${ORIGIN}/api/auth`],
	});
});

it("accepts a real token, and refuses it once one letter has changed", async () => {
	const { tokens } = await connect(newBrowser());
	const [head = "", body = "", signature = ""] = tokens.access_token.split(".");
	expect((await callTool(tokens.access_token, "list_notes")).status).toBe(200);
	const changed = `${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
	expectDirections(await callTool(`${head}.${body}.${changed}`, "list_notes"));
	expectDirections(await callTool("not-a-token", "list_notes"));
});

it("refuses a token that is expired, for another server or from another sign-in server", async () => {
	const { userId } = await connect(newBrowser());
	// The same token with nothing wrong works, so each refusal has one cause.
	expect((await callTool(await makeToken(userId), "list_notes")).status).toBe(200);
	const hourAgo = Math.floor(Date.now() / 1000) - 3600;
	const problems: Array<Changes> = [
		{ iat: hourAgo - 60, exp: hourAgo },
		{ aud: "https://another-server.example/mcp" },
		{ iss: "https://another-sign-in.example" },
	];
	for (const problem of problems) {
		expectDirections(await callTool(await makeToken(userId, problem), "list_notes"));
	}
});

it("refuses a token for a company the person doesn't belong to", async () => {
	const [ali, sana] = [await connect(newBrowser()), await connect(newBrowser())];
	const token = await makeToken(ali.userId, { [COMPANY_CLAIM]: `personal-${sana.userId}` });
	expectDirections(await callTool(token, "list_notes"));
	const noCompany = await makeToken(ali.userId, { [COMPANY_CLAIM]: undefined });
	expectDirections(await callTool(noCompany, "list_notes"));
});

it("refuses a token without permission for notes", async () => {
	const { userId } = await connect(newBrowser());
	const token = await makeToken(userId, { scope: "offline_access" });
	expect((await callTool(token, "list_notes")).status).toBe(403);
});

it("refuses a removed person on their very next call", async () => {
	const { userId, tokens } = await connect(newBrowser());
	expect((await callTool(tokens.access_token, "list_notes")).status).toBe(200);
	await env.DB.prepare("DELETE FROM member WHERE userId = ?1").bind(userId).run();
	const response = await callTool(tokens.access_token, "list_notes");
	expectDirections(response);
	expect(await response.text()).toContain("You no longer belong to this company");
});

it("uses today's role, not the role from when the token was made", async () => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	const { userId, tokens } = await connect(newBrowser());
	const save = () =>
		callTool(tokens.access_token, "create_note", { customer: "Hotel Lira", text: "A secret" });
	expect((await save()).status).toBe(200);
	await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1").bind(userId).run();
	expect((await save()).status).toBe(200);

	const lines = z.array(z.looseObject({ event: z.string() })).parse(log.mock.calls.flat());
	const who = { event: "note.created", userId, companyId: `personal-${userId}` };
	expect(lines).toMatchObject([
		{ ...who, role: "admin" },
		{ ...who, role: "member" },
	]);
	expect(JSON.stringify(lines)).not.toMatch(/Hotel Lira|A secret/);
});

it("offers no tool that takes a company, a person or a role as input", async () => {
	const { tokens } = await connect(newBrowser());
	const response = await callMcp(tokens.access_token, "tools/list");
	const { result } = z
		.object({
			result: z.object({
				tools: z.array(
					z.object({
						inputSchema: z.object({ properties: z.record(z.string(), z.looseObject({})) }),
					}),
				),
			}),
		})
		.parse(await response.json());
	const inputs = result.tools.flatMap((tool) => Object.keys(tool.inputSchema.properties));
	expect(new Set(inputs)).toEqual(new Set(["customer", "text", "limit", "cursor", "id"]));
});
