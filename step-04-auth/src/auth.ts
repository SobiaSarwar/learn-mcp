import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isAllowedClientUrl } from "./client-metadata.ts";
import { createPersonalCompany, findRole, listCompanies } from "./companies.ts";

export const AUTH_PATH = "/api/auth";

// The name of the company's field inside the token.
export const COMPANY_CLAIM = "urn:learn-mcp:company";

export interface AuthSettings {
	// Where this server lives, without a path: https://example.workers.dev
	origin: string;
	secret: string;
}

// Kept apart from createAuth because the Better Auth command line, which writes
// our migrations, needs the same options without a D1 database.
export function authOptions({ origin, secret }: AuthSettings, getDb: () => D1Database) {
	return {
		appName: "Stockroom Notes",
		baseURL: origin,
		basePath: AUTH_PATH,
		secret,
		telemetry: { enabled: false },
		// The jwt plugin's own token route would hand out tokens that skip consent.
		disabledPaths: ["/token"],
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 12,
			maxPasswordLength: 128,
		},
		rateLimit: {
			enabled: true,
			// A Worker runs as many copies, so the count must live in the database.
			storage: "database" as const,
			customRules: {
				"/sign-in/email": { window: 60, max: 5 },
				"/sign-up/email": { window: 60, max: 5 },
			},
		},
		advanced: {
			// Cloudflare sets this header itself, so a caller can't fake it.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},
		databaseHooks: {
			session: {
				create: {
					// Runs at every sign-in, just before the session is saved.
					before: async (session: { userId: string }) => {
						let companies = await listCompanies(getDb(), session.userId);
						if (companies.length === 0) {
							await createPersonalCompany(getDb(), session.userId);
							companies = await listCompanies(getDb(), session.userId);
						}
						// With more than one company, the person chooses on the next page.
						const only = companies.length === 1 ? companies[0] : undefined;
						return { data: { ...session, activeOrganizationId: only?.id ?? null } };
					},
				},
			},
		},
		plugins: [
			// Signs the tokens. Apps get a token only through the OAuth sign-in, so
			// the extra header that would carry one is off.
			jwt({ disableSettingJwtHeader: true }),
			organization({
				creatorRole: "admin" as const,
				// Companies are made at first sign-in only.
				allowUserToCreateOrganization: false,
				disableOrganizationDeletion: true,
			}),
			mcp({
				loginPage: "/sign-in",
				consentPage: "/consent",
				signup: { page: "/sign-up" },
				// Every token is made for this address and is useless anywhere else.
				resource: `${origin}/mcp`,
				scopes: ["notes", "offline_access"],
				// People only: no tokens for a program with nobody signed in.
				grantTypes: ["authorization_code", "refresh_token"],
				// A used refresh token never works twice, so a stolen copy is noticed.
				refreshTokenReuseInterval: 0,
				// We build this object for every request; remember what is already saved.
				resourceSeedScope: "process",
				// The older way for apps to introduce themselves, for apps that can't use
				// a metadata document. Anyone can register an app this way, so the consent
				// page always shows where the person will be sent.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultApplicationType: "infer",
				postLogin: {
					page: "/choose-company",
					shouldRedirect: async ({ user, session, isContinuation }) => {
						const companies = await listCompanies(getDb(), user.id);
						if (!companies.some((company) => company.id === session.activeOrganizationId)) {
							return true;
						}
						// Ask again on each new connection, but only once per connection.
						return !isContinuation && companies.length > 1;
					},
					// Consent is stored for this company only, and the token gets it below.
					consentReferenceId: async ({ user, session }) => {
						const companyId = session.activeOrganizationId;
						if (typeof companyId !== "string" || !(await findRole(getDb(), companyId, user.id))) {
							throw new APIError("FORBIDDEN", { message: "Choose a company first" });
						}
						return companyId;
					},
				},
				// Runs for every token, renewals included, so a person who has left the
				// company can't renew their way back in.
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user || !referenceId || !(await findRole(getDb(), referenceId, user.id))) {
						throw new APIError("FORBIDDEN", { message: "You no longer belong to this company" });
					}
					return { [COMPANY_CLAIM]: referenceId };
				},
			}),
			cimd({
				fetchClientMetadataResource: fetchClientMetadata,
				isMetadataDocumentUrlAllowed: isAllowedClientUrl,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	};
}

// Built for each request: on Workers, work started by one request can't be
// waited for by another, so a shared copy could hang.
export function createAuth(settings: AuthSettings, db: D1Database) {
	return betterAuth({ ...authOptions(settings, () => db), database: db });
}

export type Auth = ReturnType<typeof createAuth>;

// "localhost" and "127.0.0.1" mean the server that runs on this computer.
export function isLocal(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1";
}

// The address in every token must be the real one, so it comes from our settings
// and not from the request. Only a server on this computer uses its own address.
export function settingsFor(request: Request, env: Env): AuthSettings {
	const { origin, hostname } = new URL(request.url);
	return {
		origin: isLocal(hostname) ? origin : env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
	};
}
