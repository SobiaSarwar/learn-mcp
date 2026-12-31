// Lets a test send MCP requests as a particular person.
import { env, exports } from "cloudflare:workers";
import { COMPANY_CLAIM, createAuth } from "../src/auth.ts";
import { ORIGIN } from "./sign-in.ts";

const PROTOCOL_VERSION = "2026-07-28";

export type ToolArguments = Record<string, string | number>;

// The fields of a token that a test changes.
export type Changes = Record<string, string | number | undefined>;

export type Params = Record<string, string | ToolArguments | Record<string, boolean>>;

export function mcpRequest(token: string | null, method: string, params: Params = {}) {
	const headers = new Headers({
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
	});
	// The header repeats what is being used: a tool's name or a resource's address.
	const target = params.name ?? params.uri;
	if (typeof target === "string") {
		headers.set("Mcp-Name", target);
	}
	if (token !== null) {
		headers.set("Authorization", `Bearer ${token}`);
	}
	return new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}/mcp`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

export function callMcp(token: string | null, method: string, params: Params = {}) {
	return exports.default.fetch(mcpRequest(token, method, params));
}

export function callTool(token: string | null, name: string, args: ToolArguments = {}) {
	return callMcp(token, "tools/call", { name, arguments: args });
}

// Makes a token with the server's own key, so that only the changed part can be
// the reason why it is refused.
export async function makeToken(userId: string, changes: Changes = {}): Promise<string> {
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
