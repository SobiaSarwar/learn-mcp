// What the tests need to act as a person who connects an app and signs in.
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { z } from "zod";
import { COMPANY_CLAIM } from "../src/auth.ts";

export const ORIGIN = "http://localhost";
export const PASSWORD = "correct horse battery staple";
const CALLBACK = "https://app.example/callback";

export const tokenSchema = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	scope: z.string(),
	expires_in: z.number(),
});

// A person's browser: it keeps cookies and doesn't follow redirects by itself.
export class Browser {
	readonly cookies = new Map<string, string>();
	readonly address: string;
	constructor(address: string = crypto.randomUUID()) {
		// Each person comes from their own address, so one test's tries don't count
		// against another's.
		this.address = address;
	}

	async open(url: string, form?: Record<string, string>, origin = ORIGIN): Promise<Response> {
		const headers = new Headers({
			"cf-connecting-ip": this.address,
			Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
		});
		if (form) {
			headers.set("Origin", origin);
		}
		const response = await exports.default.fetch(new URL(url, ORIGIN), {
			method: form ? "POST" : "GET",
			headers,
			body: form ? new URLSearchParams(form) : null,
			redirect: "manual",
		});
		for (const cookie of response.headers.getSetCookie()) {
			const [pair = ""] = cookie.split(";");
			const split = pair.indexOf("=");
			this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
		}
		return response;
	}
}

let nextAddress = 1;
export function newBrowser() {
	nextAddress += 1;
	return new Browser(`203.0.113.${nextAddress}`);
}

export function location(response: Response): string {
	const target = response.headers.get("Location");
	expect(target, `status ${response.status}`).toBeTruthy();
	return target ?? "";
}

export function pathOf(address: string): string {
	return new URL(address, ORIGIN).pathname;
}

// Saves an app straight into the test database, because our server lets nobody
// register one. Real apps come in through their identity page.
export async function registerApp(name = "<b>Test app</b>"): Promise<string> {
	const clientId = crypto.randomUUID();
	const now = new Date().toISOString();
	// The first request makes the sign-in server save the address of /mcp, and an
	// app must be linked to it.
	await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
	await env.DB.prepare(
		`INSERT INTO oauthClient (id, clientId, name, redirectUris, tokenEndpointAuthMethod,
			grantTypes, responseTypes, scopes, requirePKCE, createdAt, updatedAt)
		VALUES (?1, ?1, ?2, ?3, 'none', ?4, ?5, ?6, 1, ?7, ?7)`,
	)
		.bind(
			clientId,
			name,
			JSON.stringify([CALLBACK]),
			JSON.stringify(["authorization_code", "refresh_token"]),
			JSON.stringify(["code"]),
			JSON.stringify(["notes", "offline_access"]),
			now,
		)
		.run();
	await env.DB.prepare(
		"INSERT INTO oauthClientResource (id, clientId, resourceId, createdAt) VALUES (?1, ?1, ?2, ?3)",
	)
		.bind(clientId, `${ORIGIN}/mcp`, now)
		.run();
	return clientId;
}

export async function startConnecting(clientId: string, redirectUri = CALLBACK) {
	const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope: "notes offline_access",
		state: "the-state",
		resource: `${ORIGIN}/mcp`,
		code_challenge: Buffer.from(hash).toString("base64url"),
		code_challenge_method: "S256",
	});
	return { verifier, clientId, redirectUri, url: `/api/auth/oauth2/authorize?${query.toString()}` };
}

export type Connection = Awaited<ReturnType<typeof startConnecting>>;

export function askForToken(fields: Record<string, string>) {
	return exports.default.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
		method: "POST",
		headers: { "cf-connecting-ip": newBrowser().address },
		body: new URLSearchParams(fields),
	});
}

export async function finishConnecting(connection: Connection, callback: string) {
	const url = new URL(callback);
	expect(url.origin + url.pathname).toBe(connection.redirectUri);
	expect(url.searchParams.get("state")).toBe("the-state");
	const response = await askForToken({
		grant_type: "authorization_code",
		code: url.searchParams.get("code") ?? "",
		redirect_uri: connection.redirectUri,
		client_id: connection.clientId,
		code_verifier: connection.verifier,
	});
	const body = await response.json();
	expect(response.status, JSON.stringify(body)).toBe(200);
	return tokenSchema.parse(body);
}

export function readToken(token: string) {
	const [, payload = ""] = token.split(".");
	return z
		.looseObject({ aud: z.string(), sub: z.string(), iss: z.string(), [COMPANY_CLAIM]: z.string() })
		.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
}

// Creates an account and stops at the consent page.
export async function signUp(browser: Browser, connection: Connection, name = "Ali") {
	const email = `${crypto.randomUUID()}@example.com`;
	const signIn = location(await browser.open(connection.url));
	expect(pathOf(signIn)).toBe("/sign-in");
	const signUpUrl = signIn.replace("/sign-in", "/sign-up");
	const response = await browser.open(signUpUrl, { name, email, password: PASSWORD });
	expect(response.status, await response.clone().text()).toBe(303);
	const user = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?1')
		.bind(email)
		.first<string>("id");
	return { email, userId: user ?? "", consentUrl: location(response) };
}

export async function connect(browser: Browser, name?: string) {
	const connection = await startConnecting(await registerApp());
	const person = await signUp(browser, connection, name);
	const allowed = await browser.open(person.consentUrl, { answer: "allow" });
	return { ...person, connection, tokens: await finishConnecting(connection, location(allowed)) };
}
