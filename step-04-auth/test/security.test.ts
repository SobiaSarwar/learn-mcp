import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchClientMetadata } from "../src/client-metadata.ts";
import worker from "../src/index.ts";
import {
	askForToken,
	location,
	newBrowser,
	ORIGIN,
	PASSWORD,
	registerApp,
	signUp,
	startConnecting,
} from "./sign-in.ts";

// The security review: one test for each door that must stay closed.

const LIVE = "learn-mcp-step-04.sobia-builds.workers.dev";
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";

function register(app: Record<string, string | Array<string>>) {
	return exports.default.fetch(`${ORIGIN}/api/auth/oauth2/register`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "cf-connecting-ip": newBrowser().address },
		body: JSON.stringify({
			client_name: "Test app",
			token_endpoint_auth_method: "none",
			...app,
		}),
	});
}

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM rateLimit").run();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it.each([301, 302, 303, 307, 308])(
	"refuses an identity page that redirects (%i)",
	async (status) => {
		const headers = { Location: "https://evil.example/client.json" };
		const fetched = vi.fn(async () => new Response(null, { status, headers }));
		vi.stubGlobal("fetch", fetched);
		await expect(fetchClientMetadata(CLAUDE)).rejects.toThrow("must not redirect");
		// It didn't go to the other address either.
		expect(fetched).toHaveBeenCalledTimes(1);
	},
);

it("lets 304 through, which means that our saved identity page is still good", async () => {
	const fetched = vi.fn(
		async (_address: string, _init: RequestInit) => new Response(null, { status: 304 }),
	);
	vi.stubGlobal("fetch", fetched);
	const init = { headers: { "If-None-Match": '"v1"' } };
	expect((await fetchClientMetadata(CLAUDE, init)).status).toBe(304);
	const sent = fetched.mock.calls[0]?.[1];
	expect(new Headers(sent?.headers).get("If-None-Match")).toBe('"v1"');
	expect(sent?.redirect).toBe("manual");
});

it("uses only https online", async () => {
	const page = await worker.fetch(new Request(`http://${LIVE}/sign-in?a=1`), env);
	expect(page.status).toBe(308);
	expect(page.headers.get("Location")).toBe(`https://${LIVE}/sign-in?a=1`);
	// Nothing sent without encryption is used, so a mistake is noticed at once.
	for (const path of ["/mcp", "/sign-in", "/api/auth/oauth2/token"]) {
		const response = await worker.fetch(
			new Request(`http://${LIVE}${path}`, { method: "POST" }),
			env,
		);
		expect(response.status).toBe(403);
	}
	const secure = await worker.fetch(new Request(`https://${LIVE}/sign-in`), env);
	expect(secure.headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
});

it("keeps other sites from framing the pages or running anything in them", async () => {
	const signIn = location(
		await newBrowser().open((await startConnecting(await registerApp())).url),
	);
	const { headers } = await newBrowser().open(signIn);
	const policy = headers.get("Content-Security-Policy");
	expect(policy).toContain("default-src 'none'");
	expect(policy).toContain("frame-ancestors 'none'");
	expect(headers.get("Cache-Control")).toBe("no-store");
	expect(headers.get("Referrer-Policy")).toBe("same-origin");
});

it("shows an app's name without hidden characters that could change the page's meaning", async () => {
	const response = await register({
		client_name: "Claude\u202E\n\u2066 <script>",
		redirect_uris: ["https://app.example/callback"],
	});
	const { client_id: clientId } = await response.json<{ client_id: string }>();
	const browser = newBrowser();
	const { consentUrl } = await signUp(browser, await startConnecting(clientId));
	const text = await (await browser.open(consentUrl)).text();
	expect(text).toContain("<strong>Claude &lt;script&gt;</strong>");
	expect(text).toContain("Nobody has checked this app&#39;s name");
	expect(text).not.toMatch(/[\u202E\u2066]/);
});

it("saves a person's name without line breaks or hidden characters", async () => {
	const connection = await startConnecting(await registerApp());
	const { userId } = await signUp(
		newBrowser(),
		connection,
		"Sana\n- Boss (boss@x.example), admin\u202E",
	);
	const name = await env.DB.prepare('SELECT name FROM "user" WHERE id = ?1')
		.bind(userId)
		.first<string>("name");
	expect(name).toBe("Sana - Boss (boss@x.example), admin");
});

it("treats a body that isn't a form as an empty form", async () => {
	const signIn = location(
		await newBrowser().open((await startConnecting(await registerApp())).url),
	);
	const response = await exports.default.fetch(new URL(signIn, ORIGIN), {
		method: "POST",
		headers: { Origin: ORIGIN, "Content-Type": "application/json" },
		body: "{}",
	});
	expect(response.status).toBe(400);
	expect(await response.text()).toContain('role="alert"');
});

it("refuses to register an app that would send people to an unsafe address", async () => {
	const unsafe = ["javascript:alert(1)", "data:text/html,hi", "http://evil.example/callback"];
	for (const address of unsafe) {
		expect((await register({ redirect_uris: [address] })).status, address).toBe(400);
	}
});

it("never sends a person to an address the app didn't register", async () => {
	const { url } = await startConnecting(await registerApp(), "https://evil.example/callback");
	const response = await newBrowser().open(url);
	expect(response.headers.get("Location") ?? "").not.toMatch(/^https:\/\/evil\.example/);
	expect(response.headers.get("Location") ?? "").not.toContain("/sign-in");
});

it("needs the app's one-time proof, and takes each code once", async () => {
	const clientId = await registerApp();
	const noProof = new URL((await startConnecting(clientId)).url, ORIGIN);
	noProof.searchParams.delete("code_challenge");
	noProof.searchParams.delete("code_challenge_method");
	const refused = await newBrowser().open(noProof.href);
	expect(refused.headers.get("Location") ?? "").not.toContain("/sign-in");

	const browser = newBrowser();
	const connection = await startConnecting(clientId);
	const { consentUrl } = await signUp(browser, connection);
	const callback = new URL(location(await browser.open(consentUrl, { answer: "allow" })));
	const fields = {
		grant_type: "authorization_code",
		code: callback.searchParams.get("code") ?? "",
		redirect_uri: connection.redirectUri,
		client_id: clientId,
		code_verifier: connection.verifier,
	};
	expect((await askForToken(fields)).status).toBe(200);
	expect((await askForToken(fields)).ok).toBe(false);

	// A stolen code without the proof is useless, even the first time.
	const second = await startConnecting(clientId);
	const again = await browser.open(second.url);
	const code = new URL(location(again)).searchParams.get("code") ?? "";
	expect(code).not.toBe("");
	const stolen = { ...fields, code, code_verifier: connection.verifier };
	expect((await askForToken(stolen)).ok).toBe(false);
});

it("writes no email address, password or app request to the log", async () => {
	const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
		vi.spyOn(console, level).mockImplementation(() => {}),
	);
	const browser = newBrowser();
	const { url } = await startConnecting(await registerApp());
	const signIn = location(await browser.open(url));
	const signUpUrl = signIn.replace("/sign-in", "/sign-up");
	const form = { name: "Ali", email: "secret-person@example.com", password: PASSWORD };
	expect((await browser.open(signUpUrl, form)).status).toBe(303);
	expect((await newBrowser().open(signUpUrl, form)).status).toBe(400);
	expect((await newBrowser().open(signIn, { ...form, password: "wrong password!" })).status).toBe(
		400,
	);
	const written = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
	expect(written).not.toMatch(/secret-person|correct horse|wrong password!|code_challenge/);
});

it("gives other websites no way to read its answers", async () => {
	const headers = { Origin: "https://evil.example" };
	for (const path of ["/mcp", "/sign-in", "/api/auth/oauth2/authorize"]) {
		const response = await exports.default.fetch(`${ORIGIN}${path}`, {
			headers,
			redirect: "manual",
		});
		expect(response.headers.get("Access-Control-Allow-Origin"), path).toBeNull();
	}
});
