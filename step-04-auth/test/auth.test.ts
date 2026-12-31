import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { COMPANY_CLAIM } from "../src/auth.ts";
import { fetchClientMetadata } from "../src/client-metadata.ts";
import { createPersonalCompany, findRole, listCompanies } from "../src/companies.ts";
import {
	askForToken,
	connect,
	finishConnecting,
	location,
	newBrowser,
	ORIGIN,
	PASSWORD,
	pathOf,
	readToken,
	registerApp,
	signUp,
	startConnecting,
	tokenSchema,
} from "./sign-in.ts";

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT = "https://chatgpt.com/oauth/client.json";

async function addToNewCompany(userId: string, companyId: string, role: string) {
	const now = new Date().toISOString();
	await env.DB.batch([
		env.DB.prepare(
			"INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?1, ?1, ?2)",
		).bind(companyId, now),
		env.DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
		).bind(crypto.randomUUID(), companyId, userId, role, now),
	]);
}

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM rateLimit").run();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

it("tells apps where and how to sign in", async () => {
	const resource = await exports.default.fetch(
		`${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
	);
	expect(await resource.json()).toMatchObject({
		resource: `${ORIGIN}/mcp`,
		authorization_servers: [`${ORIGIN}/api/auth`],
		scopes_supported: ["notes"],
	});
	const server = await exports.default.fetch(
		`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
	);
	const details = await server.json();
	// Apps are not told about the older way to register, because it is off.
	expect(details).not.toHaveProperty("registration_endpoint");
	expect(details).toMatchObject({
		issuer: `${ORIGIN}/api/auth`,
		client_id_metadata_document_supported: true,
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: expect.arrayContaining(["none", "private_key_jwt"]),
		grant_types_supported: ["authorization_code", "refresh_token"],
	});
});

it("makes an account, a personal company and a token for this server only", async () => {
	const { userId, tokens } = await connect(newBrowser(), "Ali");
	expect(await listCompanies(env.DB, userId)).toEqual([
		{ id: `personal-${userId}`, name: "Ali's company", role: "admin" },
	]);
	expect(readToken(tokens.access_token)).toMatchObject({
		aud: `${ORIGIN}/mcp`,
		iss: `${ORIGIN}/api/auth`,
		sub: userId,
		[COMPANY_CLAIM]: `personal-${userId}`,
	});
	expect(tokens.scope.split(" ").toSorted()).toEqual(["notes", "offline_access"]);
});

it("shows on the consent page who is asking and where the person will go", async () => {
	const browser = newBrowser();
	const { consentUrl, email } = await signUp(browser, await startConnecting(await registerApp()));
	expect(pathOf(consentUrl)).toBe("/consent");
	const response = await browser.open(consentUrl);
	const text = await response.text();
	expect(response.status).toBe(200);
	expect(text).toContain("app.example");
	expect(text).toContain("Ali&#39;s company");
	expect(text).toContain(email);
	// The app's name is somebody else's text, so it must not become HTML.
	expect(text).toContain("&lt;b&gt;Test app&lt;/b&gt;");
	expect(text).not.toContain("<b>");
	expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
});

it("gives no code when the person says no", async () => {
	const browser = newBrowser();
	const { consentUrl } = await signUp(browser, await startConnecting(await registerApp()));
	const denied = new URL(location(await browser.open(consentUrl, { answer: "deny" })));
	expect(denied.searchParams.get("error")).toBe("access_denied");
	expect(denied.searchParams.has("code")).toBe(false);
});

it("signs an existing person in, and refuses a wrong password", async () => {
	const { email } = await connect(newBrowser());
	const browser = newBrowser();
	const signIn = location(await browser.open((await startConnecting(await registerApp())).url));
	const wrong = await browser.open(signIn, { email, password: "not the right password" });
	expect(wrong.status).toBe(400);
	expect(await wrong.text()).toContain("Invalid email or password");
	const right = await browser.open(signIn, { email, password: PASSWORD });
	expect(pathOf(location(right))).toBe("/consent");
});

it("refuses a short password and a second account for one email", async () => {
	const { email } = await connect(newBrowser());
	const browser = newBrowser();
	const signIn = location(await browser.open((await startConnecting(await registerApp())).url));
	const signUpUrl = signIn.replace("/sign-in", "/sign-up");
	const short = await browser.open(signUpUrl, {
		name: "Sana",
		email: "new@example.com",
		password: "short",
	});
	expect(short.status).toBe(400);
	const again = await browser.open(signUpUrl, { name: "Sana", email, password: PASSWORD });
	expect(again.status).toBe(400);
});

it("never saves the password itself", async () => {
	const { userId } = await connect(newBrowser());
	const saved = await env.DB.prepare("SELECT password FROM account WHERE userId = ?1")
		.bind(userId)
		.first<string>("password");
	expect(saved).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
});

it("stops repeated tries from one address", async () => {
	const browser = newBrowser();
	const signIn = location(await browser.open((await startConnecting(await registerApp())).url));
	const statuses: Array<number> = [];
	let last = "";
	for (let attempt = 0; attempt < 6; attempt += 1) {
		const response = await browser.open(signIn, { email: "ali@example.com", password: "guess" });
		statuses.push(response.status);
		last = await response.text();
	}
	expect(statuses).toEqual([400, 400, 400, 400, 400, 400]);
	expect(last).toContain("Too many tries");
});

it("asks which company when there is more than one, and puts it in the token", async () => {
	const { email, userId } = await connect(newBrowser());
	const companyId = `lira-${userId}`;
	await addToNewCompany(userId, companyId, "member");
	const browser = newBrowser();
	const connection = await startConnecting(await registerApp());
	const signIn = location(await browser.open(connection.url));
	const choose = location(await browser.open(signIn, { email, password: PASSWORD }));
	expect(pathOf(choose)).toBe("/choose-company");
	expect(await (await browser.open(choose)).text()).toContain(`${companyId} (member)`);

	const foreign = await browser.open(choose, { company: "personal-somebody-else" });
	expect(foreign.status).toBe(400);

	const consent = location(await browser.open(choose, { company: companyId }));
	expect(pathOf(consent)).toBe("/consent");
	const allowed = location(await browser.open(consent, { answer: "allow" }));
	const tokens = await finishConnecting(connection, allowed);
	expect(readToken(tokens.access_token)[COMPANY_CLAIM]).toBe(companyId);
});

it("renews a token once, and not after the person has left the company", async () => {
	const { tokens, connection, userId } = await connect(newBrowser());
	const renew = (refreshToken: string) =>
		askForToken({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: connection.clientId,
			resource: `${ORIGIN}/mcp`,
		});
	const renewed = tokenSchema.parse(await (await renew(tokens.refresh_token)).json());
	expect(readToken(renewed.access_token)[COMPANY_CLAIM]).toBe(`personal-${userId}`);

	await env.DB.prepare("DELETE FROM member WHERE userId = ?1").bind(userId).run();
	expect((await renew(renewed.refresh_token)).ok).toBe(false);
});

it("refuses a used refresh token", async () => {
	const { tokens, connection } = await connect(newBrowser());
	const fields = {
		grant_type: "refresh_token",
		refresh_token: tokens.refresh_token,
		client_id: connection.clientId,
	};
	expect((await askForToken(fields)).ok).toBe(true);
	expect((await askForToken(fields)).ok).toBe(false);
});

it("makes one personal company, however often it is asked", async () => {
	const { userId } = await connect(newBrowser());
	await Promise.all([1, 2, 3].map(() => createPersonalCompany(env.DB, userId)));
	expect(await listCompanies(env.DB, userId)).toHaveLength(1);
});

it("does not let a removed person back into their first company", async () => {
	const first = await connect(newBrowser());
	const other = await connect(newBrowser());
	const companyId = `personal-${first.userId}`;
	await env.DB.prepare("UPDATE member SET userId = ?1 WHERE organizationId = ?2")
		.bind(other.userId, companyId)
		.run();
	await createPersonalCompany(env.DB, first.userId);
	expect(await findRole(env.DB, companyId, first.userId)).toBeNull();
});

it("refuses a changed address and a form from another site", async () => {
	const browser = newBrowser();
	const signIn = location(await browser.open((await startConnecting(await registerApp())).url));
	const changed = new URL(signIn, ORIGIN);
	changed.searchParams.set("redirect_uri", "https://evil.example/");
	expect((await browser.open(changed.href)).status).toBe(400);
	expect((await browser.open("/sign-in")).status).toBe(400);
	const foreign = await browser.open(
		signIn,
		{ email: "a@example.com", password: PASSWORD },
		"https://evil.example",
	);
	expect(foreign.status).toBe(403);
});

it("keeps the rest of Better Auth closed", async () => {
	const paths = [
		"organization/invite-member",
		"organization/accept-invitation",
		"organization/create",
		"organization/update-member-role",
		"sign-up/email",
		"token",
	];
	const responses = await Promise.all(
		paths.map((path) =>
			exports.default.fetch(`${ORIGIN}/api/auth/${path}`, { method: "POST", body: "{}" }),
		),
	);
	expect(responses.map((response) => response.status)).toEqual(paths.map(() => 404));
});

// The two documents below were copied from Claude and ChatGPT.
const DOCUMENTS = new Map([
	[
		CLAUDE,
		{
			client_id: CLAUDE,
			client_name: "Claude",
			client_uri: "https://claude.ai",
			redirect_uris: [CLAUDE_CALLBACK],
			grant_types: [
				"authorization_code",
				"refresh_token",
				"urn:ietf:params:oauth:grant-type:jwt-bearer",
			],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		},
	],
	[
		CHATGPT,
		{
			client_id: CHATGPT,
			client_uri: "https://chatgpt.com/",
			redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
			client_name: "ChatGPT",
			token_endpoint_auth_method: "private_key_jwt",
			grant_types: [
				"authorization_code",
				"refresh_token",
				"urn:ietf:params:oauth:grant-type:jwt-bearer",
			],
			response_types: ["code"],
			token_endpoint_auth_signing_alg: "RS256",
			jwks_uri: "https://chatgpt.com/oauth/jwks.json",
		},
	],
]);

function publishDocuments() {
	const fetched = vi.fn(async (input: string) => Response.json(DOCUMENTS.get(input)));
	vi.stubGlobal("fetch", fetched);
	return fetched;
}

it("lets Claude connect with its identity page, without registering", async () => {
	const fetched = publishDocuments();
	const browser = newBrowser();
	const connection = await startConnecting(CLAUDE, CLAUDE_CALLBACK);
	const { consentUrl } = await signUp(browser, connection);
	expect(await (await browser.open(consentUrl)).text()).toContain("claude.ai");
	const allowed = location(await browser.open(consentUrl, { answer: "allow" }));
	const tokens = await finishConnecting(connection, allowed);
	expect(readToken(tokens.access_token).aud).toBe(`${ORIGIN}/mcp`);
	expect(fetched).toHaveBeenCalled();
});

it("accepts ChatGPT's identity page", async () => {
	publishDocuments();
	const connection = await startConnecting(
		CHATGPT,
		"https://chatgpt.com/connector_platform_oauth_redirect",
	);
	expect(pathOf(location(await newBrowser().open(connection.url)))).toBe("/sign-in");
});

it("doesn't open an identity page that is not on the list", async () => {
	const fetched = publishDocuments();
	const connection = await startConnecting("https://evil.example/client.json");
	const response = await newBrowser().open(connection.url);
	expect(response.headers.get("Location") ?? "").not.toContain("/sign-in");
	expect(fetched).not.toHaveBeenCalled();
	await expect(fetchClientMetadata("http://claude.ai/x")).rejects.toThrow("not on our list");
});
