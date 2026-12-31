import { requireMcpAuth } from "@better-auth/mcp";
import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { APIError } from "better-auth/api";
import { z } from "zod";
import type { Auth, AuthSettings } from "./auth.ts";
import { COMPANY_CLAIM } from "./auth.ts";
import { findRole } from "./companies.ts";

// Who is calling. This is the only file that decides it, and the tools can only
// read the result. Nothing here ever comes from what somebody types in a chat.
export interface Caller {
	userId: string;
	companyId: string;
	role: "admin" | "member";
}

// Our IDs hold only letters, numbers, "-" and "_". They become part of the keys
// that keep notes apart, so an ID with a ":" in it must never get through.
const idSchema = z.string().regex(/^[\w-]+$/);

const callerSchema = z.object({
	userId: idSchema,
	companyId: idSchema,
	role: z.enum(["admin", "member"]),
});

const claimsSchema = z.object({
	sub: z.string().min(1),
	azp: z.string(),
	scope: z.string(),
	exp: z.number(),
	[COMPANY_CLAIM]: z.string().min(1),
});

const SCOPES = ["notes"];

// "401, and here is where to sign in" for a token that is real but no longer
// belongs to a member of the company. The app then asks the person to sign in.
function refuse(request: Request, resource: string): Response {
	const message = "You no longer belong to this company. Please connect again.";
	const challenge = createResourceServerChallenge(
		new APIError("UNAUTHORIZED", {
			message,
			error: "invalid_token",
			error_description: message,
		}),
		resource,
		{ request, challengeScopes: SCOPES },
	);
	const headers = new Headers(challenge?.headers);
	headers.set("Content-Type", "application/json");
	return new Response(
		JSON.stringify({ jsonrpc: "2.0", error: { code: -32_000, message }, id: null }),
		{ status: 401, headers },
	);
}

// Lets a request through to the MCP server only with a valid token, and tells
// the server who is calling.
export function withCaller(
	request: Request,
	auth: Auth,
	settings: AuthSettings,
	db: D1Database,
	next: (request: Request, authInfo: AuthInfo) => Promise<Response>,
): Promise<Response> {
	const resource = `${settings.origin}/mcp`;
	// Checks the signature, who made the token, that it hasn't expired and that it
	// was made for this server. Otherwise it answers 401 with directions.
	const protectedHandler = requireMcpAuth(
		auth,
		async (checked, tokenClaims) => {
			const claims = claimsSchema.safeParse(tokenClaims);
			if (!claims.success) {
				return refuse(checked, resource);
			}
			const { sub: userId, [COMPANY_CLAIM]: companyId, azp, scope, exp } = claims.data;
			// The token can be an hour old, so the role is never read from it. Asking
			// the database now makes a removal or a new role count on the next call.
			const role = await findRole(db, companyId, userId);
			const caller = callerSchema.safeParse({ userId, companyId, role });
			if (!caller.success) {
				return refuse(checked, resource);
			}
			return next(checked, {
				token: (checked.headers.get("authorization") ?? "").replace(/^Bearer /i, ""),
				clientId: azp,
				scopes: scope.split(" "),
				expiresAt: exp,
				extra: { caller: caller.data },
			});
		},
		{ resource, requiredScopes: SCOPES },
	);
	return protectedHandler(request);
}

// Reads back what withCaller found. It throws if a request ever gets here
// without a caller, so a mistake in our routes can't open the notes to everyone.
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
	return callerSchema.parse(authInfo?.extra?.caller);
}
