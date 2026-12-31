import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { z } from "zod";
import type { Auth, AuthSettings } from "./auth.ts";
import { AUTH_PATH, isLocal } from "./auth.ts";
import { findRole, listCompanies } from "./companies.ts";
import type { SafeHtml } from "./html.ts";
import { cleanName, html, page } from "./html.ts";

// The pages a person sees while connecting an app. Better Auth sends them from
// one to the next, and each address carries the app's request with a signature.

interface PageContext {
	request: Request;
	auth: Auth;
	settings: AuthSettings;
	db: D1Database;
	// The app's request, checked: nobody has changed it since we signed it.
	query: URLSearchParams;
}

// What the browser sent. Every handler checks the fields it needs.
type Form = Record<string, string>;

type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

const PROBLEM_TRY_AGAIN = "Something went wrong. Please try again.";

// Keeps only the signed parts of the address, then checks the signature.
async function readSignedQuery(url: URL, secret: string): Promise<URLSearchParams | null> {
	const signed = new Set(["sig", "ba_param", ...url.searchParams.getAll("ba_param")]);
	const query = new URLSearchParams([...url.searchParams].filter(([key]) => signed.has(key)));
	return (await verifyOAuthQueryParams(query.toString(), secret)) ? query : null;
}

// Hands a form to Better Auth as if it had been sent there, so that its limit on
// repeated tries and its other checks all apply.
function callAuth({ request, auth, settings }: PageContext, path: string, body: object) {
	const headers = new Headers({
		"Content-Type": "application/json",
		Accept: "application/json",
		Origin: settings.origin,
	});
	for (const name of ["cf-connecting-ip", "user-agent"]) {
		const value = request.headers.get(name);
		if (value) {
			headers.set(name, value);
		}
	}
	const cookies = request.headers.get("cookie");
	if (cookies) {
		headers.set("Cookie", cookies);
	}
	return auth.handler(
		new Request(`${settings.origin}${AUTH_PATH}${path}`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		}),
	);
}

// The company this sign-in is for, saved when it was chosen.
const activeCompanySchema = z.object({ activeOrganizationId: z.string().nullish() });
const nextStepSchema = z.object({ url: z.string() });
const errorSchema = z.object({ code: z.string().optional(), message: z.string().optional() });

// Better Auth answers with the address of the next page.
async function goToNextStep(response: Response): Promise<Response | null> {
	const next = nextStepSchema.safeParse(
		await response
			.clone()
			.json()
			.catch(() => null),
	);
	if (!response.ok || !next.success) {
		return null;
	}
	const headers = new Headers({ Location: next.data.url, "Cache-Control": "no-store" });
	for (const cookie of response.headers.getSetCookie()) {
		headers.append("Set-Cookie", cookie);
	}
	return new Response(null, { status: 303, headers });
}

async function explainProblem(response: Response): Promise<string> {
	if (response.status === 429) {
		return "Too many tries. Please wait a minute, then try again.";
	}
	const error = errorSchema.safeParse(await response.json().catch(() => null));
	return error.data?.message ?? PROBLEM_TRY_AGAIN;
}

function problemNote(problem?: string): SafeHtml {
	return problem ? html`<p class="problem" role="alert">${problem}</p>` : html``;
}

function signInPage({ query }: PageContext, problem?: string, email = "") {
	return page(
		"Sign in to Stockroom Notes",
		html`${problemNote(problem)}
			<form method="post" action="/sign-in?${query.toString()}">
				<label
					>Email <input name="email" type="email" autocomplete="username" required value="${email}"
				/></label>
				<label
					>Password <input name="password" type="password" autocomplete="current-password" required
				/></label>
				<button>Sign in</button>
			</form>
			<p>New here? <a href="/sign-up?${query.toString()}">Create an account</a></p>`,
		problem ? 400 : 200,
	);
}

function signUpPage({ query }: PageContext, problem?: string, name = "", email = "") {
	return page(
		"Create your account",
		html`${problemNote(problem)}
			<form method="post" action="/sign-up?${query.toString()}">
				<label
					>Name <input name="name" autocomplete="name" maxlength="100" required value="${name}"
				/></label>
				<label
					>Email <input name="email" type="email" autocomplete="username" required value="${email}"
				/></label>
				<label
					>Password, at least 12 characters
					<input
						name="password"
						type="password"
						autocomplete="new-password"
						minlength="12"
						maxlength="128"
						required
				/></label>
				<button>Create account</button>
			</form>
			<p>We can't reset a forgotten password yet, so keep it in a password manager.</p>
			<p>Already have an account? <a href="/sign-in?${query.toString()}">Sign in</a></p>`,
		problem ? 400 : 200,
	);
}

function otherAccountForm(query: URLSearchParams, email: string): SafeHtml {
	return html`<form method="post" action="/sign-out?${query.toString()}">
		<p>You are signed in as ${email}.</p>
		<button>Use another account</button>
	</form>`;
}

async function companyPage({ query, db }: PageContext, { user }: Session, problem?: string) {
	const companies = await listCompanies(db, user.id);
	const buttons = companies.map(
		(company) =>
			html`<button name="company" value="${company.id}">${company.name} (${company.role})</button>`,
	);
	return page(
		"Choose a company",
		html`${problemNote(problem)}
			<p>The app will only see your notes in the company you choose.</p>
			<form method="post" action="/choose-company?${query.toString()}">${buttons}</form>
			${otherAccountForm(query, user.email)}`,
		problem ? 400 : 200,
	);
}

async function consentPage(context: PageContext, { user, session }: Session, problem?: string) {
	const { query, auth, request, db } = context;
	const clientId = query.get("client_id") ?? "";
	const [client, companies] = await Promise.all([
		auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers }),
		listCompanies(db, user.id),
	]);
	const { activeOrganizationId } = activeCompanySchema.parse(session);
	const company = companies.find(({ id }) => id === activeOrganizationId);
	const redirect = URL.parse(query.get("redirect_uri") ?? "");
	const destination = redirect?.host || redirect?.href || "an unknown address";
	const isThisComputer = isLocal(redirect?.hostname ?? "");
	// An app chooses its own name, so the page shows its real addresses too.
	const publisher = URL.parse(clientId)?.host;
	return page(
		"Allow this app?",
		html`${problemNote(problem)}
			<p>
				An app that calls itself
				<strong>${cleanName(client.client_name ?? "") || "(no name)"}</strong> wants to read, save
				and delete your notes in <strong>${company?.name ?? "(no company)"}</strong>.
			</p>
			<p>
				${publisher ? html`Its identity page is on <strong>${publisher}</strong>.` : "Nobody has checked this app's name."}
				You will be sent to <strong>${destination}</strong>.
			</p>
			${
				isThisComputer
					? html`<p class="problem">
							This is a program on your own computer. Allow it only if you started connecting it
							yourself just now.
						</p>`
					: html``
			}
			<form method="post" action="/consent?${query.toString()}">
				<button name="answer" value="allow">Allow</button>
				<button name="answer" value="deny">Don't allow</button>
			</form>
			${otherAccountForm(query, user.email)}`,
		problem ? 400 : 200,
	);
}

const text = z.string().catch("");
const signInForm = z.object({ email: text, password: text });
const signUpForm = z.object({
	name: text.transform(cleanName),
	email: text,
	password: text,
});

async function handleSignIn(context: PageContext, form: Form) {
	const { email, password } = signInForm.parse(form);
	const body = { email, password, oauth_query: context.query.toString() };
	const response = await callAuth(context, "/sign-in/email", body);
	return (
		(await goToNextStep(response)) ?? signInPage(context, await explainProblem(response), email)
	);
}

async function handleSignUp(context: PageContext, form: Form) {
	const { name, email, password } = signUpForm.parse(form);
	if (!name) {
		return signUpPage(context, "Please enter your name.", name, email);
	}
	const body = { name, email, password, oauth_query: context.query.toString() };
	const response = await callAuth(context, "/sign-up/email", body);
	return (
		(await goToNextStep(response)) ??
		signUpPage(context, await explainProblem(response), name, email)
	);
}

async function handleCompany(context: PageContext, session: Session, form: Form) {
	const companyId = text.parse(form.company);
	if (!(await findRole(context.db, companyId, session.user.id))) {
		return companyPage(context, session, "Please choose one of your companies.");
	}
	const saved = await callAuth(context, "/organization/set-active", { organizationId: companyId });
	if (!saved.ok) {
		return companyPage(context, session, await explainProblem(saved));
	}
	const response = await callAuth(context, "/oauth2/continue", {
		postLogin: true,
		oauth_query: context.query.toString(),
	});
	return (
		(await goToNextStep(response)) ?? companyPage(context, session, await explainProblem(response))
	);
}

async function handleConsent(context: PageContext, session: Session, form: Form) {
	const response = await callAuth(context, "/oauth2/consent", {
		// Anything but a clear yes is a no.
		accept: form.answer === "allow",
		oauth_query: context.query.toString(),
	});
	return (
		(await goToNextStep(response)) ?? consentPage(context, session, await explainProblem(response))
	);
}

async function handleSignOut(context: PageContext) {
	const response = await callAuth(context, "/sign-out", {});
	const headers = new Headers({ Location: `/sign-in?${context.query.toString()}` });
	for (const cookie of response.headers.getSetCookie()) {
		headers.append("Set-Cookie", cookie);
	}
	return new Response(null, { status: 303, headers });
}

export const PAGE_PATHS = new Set([
	"/sign-in",
	"/sign-up",
	"/choose-company",
	"/consent",
	"/sign-out",
]);

export async function handlePage(
	request: Request,
	auth: Auth,
	settings: AuthSettings,
	db: D1Database,
): Promise<Response> {
	const url = new URL(request.url);
	const isPost = request.method === "POST";
	if (!isPost && request.method !== "GET") {
		return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
	}
	// Another website must not be able to send our forms for the person.
	if (isPost && request.headers.get("origin") !== settings.origin) {
		return page(
			"This form came from another site",
			html`<p>Please start again from your app.</p>`,
			403,
		);
	}
	// Read as text, so a body that isn't one of our forms can't cause an error: its
	// fields are just missing. It is always read, because a body left waiting can
	// hold up the next request.
	const form = Object.fromEntries(new URLSearchParams(isPost ? await request.text() : ""));
	const query = await readSignedQuery(url, settings.secret);
	if (!query) {
		return page(
			"Start from your app",
			html`<p>
				This page works only while you connect an app, and for ten minutes. Go back to Claude or
				ChatGPT and connect Stockroom Notes again.
			</p>`,
			400,
		);
	}
	const context: PageContext = { request, auth, settings, db, query };

	if (url.pathname === "/sign-in") {
		return isPost ? handleSignIn(context, form) : signInPage(context);
	}
	if (url.pathname === "/sign-up") {
		return isPost ? handleSignUp(context, form) : signUpPage(context);
	}
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return Response.redirect(`${settings.origin}/sign-in?${query.toString()}`, 303);
	}
	if (url.pathname === "/choose-company") {
		return isPost ? handleCompany(context, session, form) : companyPage(context, session);
	}
	if (url.pathname === "/consent") {
		return isPost ? handleConsent(context, session, form) : consentPage(context, session);
	}
	return isPost
		? handleSignOut(context)
		: page("Sign out", otherAccountForm(query, session.user.email));
}
