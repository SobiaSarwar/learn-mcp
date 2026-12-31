import { env } from "cloudflare:workers";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { AUTH_PATH, createAuth, isLocal, settingsFor } from "./auth.ts";
import { listMembers } from "./companies.ts";
import type { Caller } from "./identity.ts";
import { callerFrom, withCaller } from "./identity.ts";
import { createNote, deleteNote, getNote, listNotes, notesPrefix } from "./notes.ts";
import { handlePage, PAGE_PATHS } from "./pages.ts";

const noteId = z
	.string()
	.regex(/^\d{13}-[0-9a-f]{8}$/, "A note ID looks like 8201456789012-3fa9c1d2")
	.describe("The note's ID, exactly as list_notes or create_note returned it");

const noteSchema = z.object({
	id: z.string(),
	customer: z.string(),
	createdAt: z.string().describe("When the note was saved, in UTC"),
	text: z.string(),
});

// The SDK sends the whole resource list in one reply, with no next page, so we
// offer the newest notes only. An older note can still be read by its address,
// and list_notes can page through all of them.
const MAX_LISTED_RESOURCES = 50;

// How long an app may reuse a saved copy. Short, because a note can be deleted
// and the list-changed signal doesn't reach every app. Private, because notes
// are about customers, so no shared cache may hand them to someone else.
const LIST_CACHE = { ttlMs: 10_000, cacheScope: "private" } as const;
const NOTE_CACHE = { ttlMs: 60_000, cacheScope: "private" } as const;

// The line a person sees when choosing a note: who, then when. The time tells
// apart two notes about the same customer.
function resourceTitle(customer: string, createdAt: string): string {
	return `${customer}, ${createdAt.slice(0, 16).replace("T", " ")} UTC`;
}

// Say what is wrong and what to do next, so the model can recover by itself.
function toolError(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}

// The same answer for a note that never existed and for somebody else's note, so
// nobody can find out which note IDs are real.
function noteNotFound(id: string) {
	return toolError(
		`No note was found with the ID ${id}. Use list_notes to see the notes that exist, then try again with an ID from that list.`,
	);
}

// What the summarize_notes prompt puts in the chat. Notes have no tag of their
// own, so the model decides which ones match, and it must read them in full to
// do that: the list shows only the first words. Some apps send an empty box as
// "", which means no tag.
function summaryRequest(tag?: string): string {
	const [opening, whenEmpty] = tag
		? [
				`Summarize my customer notes about ${JSON.stringify(tag)}. Use \`list_notes\` to see the notes, going through every page, and \`get_note\` to read them in full and find the ones that match. The list shows only the first words of each note, so don't decide from the list alone.`,
				"If no note matches, say so.",
			]
		: [
				"Summarize all my customer notes. Use `list_notes` to see the notes, going through every page, and `get_note` to read each one in full.",
				"If there are no notes, say so.",
			];
	return `${opening} If notes are already attached to this chat, use those too. Group the summary by customer, with dates. ${whenEmpty}`;
}

// A line in the server's log for each change: who did it, in which company and
// with which role. It never holds the note's text or a customer's name.
function logChange(event: string, { companyId, userId, role }: Caller, noteId: string): void {
	console.log({ event, companyId, userId, role, noteId });
}

// Runs once per request, so no two requests ever share a server object. The
// caller comes from the checked token, so every tool below knows who is asking.
// notesChanged tells the caller's own apps to fetch their list of notes again.
function createServer(caller: Caller, notesChanged: () => void): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-04", version: "1.0.0" },
		{ cacheHints: { "resources/list": LIST_CACHE } },
	);

	// The same notes as the tools below, but here a person or their app picks one
	// to attach to a chat, instead of the model deciding to fetch it.
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				const { notes } = await listNotes(env.NOTES, caller, MAX_LISTED_RESOURCES);
				return {
					resources: notes.map((note) => {
						const title = resourceTitle(note.customer, note.createdAt);
						// Some apps show the name and others the title, so both are readable.
						return { uri: `note://${note.id}`, name: title, title, description: note.preview };
					}),
				};
			},
		}),
		{
			title: "Customer note",
			description: "One of your own notes, in full.",
			mimeType: "text/plain",
			cacheHint: NOTE_CACHE,
		},
		async (uri, variables) => {
			// The address comes from outside, so check the ID before using it as a key.
			const id = noteId.safeParse(variables.id);
			const note = id.success ? await getNote(env.NOTES, caller, id.data) : null;
			if (!note) {
				// An empty answer would look like a note with nothing in it.
				throw new ResourceNotFoundError(
					uri.href,
					`No note was found at ${uri.href}. List the resources again to see the notes that exist.`,
				);
			}
			// An app may attach only this text and drop the title, so the text itself
			// says who the note is about and when it was saved.
			const text = `${resourceTitle(note.customer, note.createdAt)}\n${note.text}`;
			return { contents: [{ uri: uri.href, mimeType: "text/plain", text }] };
		},
	);

	// A person picks this from a menu. It only writes the request: the model then
	// fetches the notes itself, so the summary uses the notes as they are now.
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize customer notes",
			description:
				"Get a summary of your customer notes, grouped by customer. Add a tag to cover one topic only.",
			argsSchema: z.object({
				tag: z
					.string()
					.trim()
					.max(50)
					.optional()
					.describe("Optional topic or customer, for example issues, prices or Hotel Lira"),
			}),
		},
		({ tag }) => ({
			messages: [{ role: "user", content: { type: "text", text: summaryRequest(tag) } }],
		}),
	);

	server.registerTool(
		"create_note",
		{
			title: "Save a customer note",
			// The model reads this text to decide when to call the tool.
			description:
				"Save a customer note to the user's own notebook. Only this user can read it, not their colleagues. Use it when the user tells you about a customer's call, visit, request or complaint and wants it saved.",
			inputSchema: z.object({
				customer: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe("The customer the note is about, for example Ali at Karachi Foods"),
				text: z
					.string()
					.trim()
					.min(1)
					.max(2000)
					.describe("What to remember, for example: Wants a price list on Friday"),
			}),
			outputSchema: noteSchema,
			// Changes data, but only by adding. A repeated call saves a second note.
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customer, text }) => {
			const note = await createNote(env.NOTES, caller, customer, text);
			logChange("note.created", caller, note.id);
			// Tell apps that are listening to fetch the list of resources again.
			notesChanged();
			// Text is for reading; structuredContent is the same answer as data.
			return {
				content: [{ type: "text", text: `Saved a note about ${note.customer} (ID ${note.id}).` }],
				structuredContent: { ...note },
			};
		},
	);

	server.registerTool(
		"list_notes",
		{
			title: "List customer notes",
			description:
				"List the user's own saved customer notes, newest first, with each note's ID, customer, date and first words. Use it when the user wants to see or find notes. To read one note in full, use get_note.",
			inputSchema: z.object({
				limit: z.number().int().min(1).max(50).default(20).describe("How many notes to return"),
				cursor: z
					.string()
					.max(1000)
					.optional()
					.describe("For the next page only: the nextCursor from the previous result"),
			}),
			outputSchema: z.object({
				notes: z.array(
					z.object({
						id: z.string(),
						customer: z.string(),
						createdAt: z.string().describe("When the note was saved, in UTC"),
						preview: z.string().describe("The first words of the note"),
					}),
				),
				nextCursor: z.string().optional().describe("Present only when there are more notes"),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			const page = await listNotes(env.NOTES, caller, limit, cursor).catch((error: unknown) => {
				if (cursor === undefined) {
					throw error;
				}
				return null;
			});
			if (!page) {
				return toolError("That cursor doesn't work. Call list_notes again without a cursor.");
			}
			const lines = page.notes.map(
				(note) =>
					`- ${note.createdAt.slice(0, 10)} ${note.customer}: ${note.preview} (ID ${note.id})`,
			);
			const more = page.nextCursor ? `\nThere are more notes. Next cursor: ${page.nextCursor}` : "";
			return {
				content: [
					{
						type: "text",
						text: lines.length ? lines.join("\n") + more : "There are no notes yet.",
					},
				],
				structuredContent: { ...page },
			};
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Read one customer note",
			description:
				"Read one customer note in full. Use it when the user wants everything written in a particular note. It needs the note's ID; if you don't have it, find it with list_notes.",
			inputSchema: z.object({ id: noteId }),
			outputSchema: noteSchema,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			const note = await getNote(env.NOTES, caller, id);
			if (!note) {
				return noteNotFound(id);
			}
			return {
				content: [
					{ type: "text", text: `${note.customer}, ${note.createdAt.slice(0, 10)}:\n${note.text}` },
				],
				structuredContent: { ...note },
			};
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete a customer note",
			description:
				"Delete one customer note forever. Use it only when the user asks to delete or remove a note. It needs the note's ID; if you don't have it, find it with list_notes.",
			inputSchema: z.object({ id: noteId }),
			outputSchema: z.object({ id: z.string(), customer: z.string() }),
			// A deleted note can't be brought back, so the app should ask the user first.
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			const note = await deleteNote(env.NOTES, caller, id);
			if (!note) {
				return noteNotFound(id);
			}
			logChange("note.deleted", caller, id);
			notesChanged();
			return {
				content: [{ type: "text", text: `Deleted the note about ${note.customer} (ID ${id}).` }],
				structuredContent: { id, customer: note.customer },
			};
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the people in the user's own company, with each person's name, email and role. Only an admin of the company may use it. Use it when an admin asks who is in the company or who has which role.",
			inputSchema: z.object({
				limit: z.number().int().min(1).max(50).default(20).describe("How many people to return"),
				offset: z
					.number()
					.int()
					.min(0)
					.max(100_000)
					.default(0)
					.describe("For the next page only: the nextOffset from the previous result"),
			}),
			outputSchema: z.object({
				members: z.array(
					z.object({
						name: z.string(),
						email: z.string().describe("As typed at sign-up; nobody has checked it"),
						role: z.string(),
						joinedAt: z.string().describe("When the person joined, in UTC"),
					}),
				),
				nextOffset: z.number().optional().describe("Present only when there are more people"),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ limit, offset }) => {
			// The role was looked up for this request, so it is today's role.
			if (caller.role !== "admin") {
				return toolError(
					"403 Forbidden: only an admin can list the people in this company, and this user is a member. Trying again won't help. They can ask an admin of their company.",
				);
			}
			const page = await listMembers(env.DB, caller.companyId, limit, offset);
			const lines = page.members.map(({ name, email, role }) => `- ${name} (${email}), ${role}`);
			const more =
				page.nextOffset === undefined
					? ""
					: `\nThere are more people. Next offset: ${page.nextOffset}`;
			return {
				content: [
					{ type: "text", text: lines.length ? lines.join("\n") + more : "Nobody else is listed." },
				],
				structuredContent: { ...page },
			};
		},
	);

	return server;
}

const MCP_PATH = "/mcp";

// A handler's notify reaches every app listening on it, so each person gets a
// handler of their own: nobody learns when somebody else saves a note. It holds
// no notes and no role, and reaches only apps on this copy of the Worker.
const handlers = new Map<string, ReturnType<typeof createMcpHandler>>();
const MAX_HANDLERS = 1000;

function handlerFor(caller: Caller) {
	const key = notesPrefix(caller);
	const existing = handlers.get(key);
	if (existing) {
		return existing;
	}
	// Forget the oldest one when there are too many. Its apps only miss a signal,
	// and they ask for the list again by themselves soon after.
	const [oldest] = handlers.keys();
	if (oldest !== undefined && handlers.size >= MAX_HANDLERS) {
		handlers.delete(oldest);
	}
	const handler = createMcpHandler(
		// The caller is read again for each request, so a new role counts at once.
		({ authInfo }) =>
			createServer(callerFrom(authInfo), () => {
				handler.notify.resourcesChanged();
			}),
		{ route: MCP_PATH },
	);
	handlers.set(key, handler);
	return handler;
}

// The only sign-in addresses that apps may call. Better Auth has many more, such
// as inviting people to a company, and those stay closed.
const APP_AUTH_PATHS = new Set([
	"/.well-known/oauth-protected-resource",
	"/.well-known/oauth-protected-resource/mcp",
	`/.well-known/oauth-authorization-server${AUTH_PATH}`,
	`${AUTH_PATH}/.well-known/oauth-authorization-server`,
	`${AUTH_PATH}/jwks`,
	`${AUTH_PATH}/error`,
	`${AUTH_PATH}/oauth2/authorize`,
	`${AUTH_PATH}/oauth2/token`,
	`${AUTH_PATH}/oauth2/register`,
	`${AUTH_PATH}/oauth2/revoke`,
]);

// Workers expects an object with a fetch method here, not the handler itself.
export default {
	async fetch(request, workerEnv) {
		const url = new URL(request.url);
		const { pathname } = url;
		// Without https, anyone on the same network could read a password or a token.
		if (url.protocol === "http:" && !isLocal(url.hostname)) {
			if (request.method !== "GET") {
				return new Response("Use the https address", { status: 403 });
			}
			url.protocol = "https:";
			return Response.redirect(url.href, 308);
		}
		const isPage = PAGE_PATHS.has(pathname);
		if (pathname !== MCP_PATH && !isPage && !APP_AUTH_PATHS.has(pathname)) {
			return new Response("Not Found", { status: 404 });
		}
		const settings = settingsFor(request, workerEnv);
		const auth = createAuth(settings, workerEnv.DB);
		if (pathname === MCP_PATH) {
			return withCaller(request, auth, settings, workerEnv.DB, (checked, authInfo) =>
				handlerFor(callerFrom(authInfo)).fetch(checked, { authInfo }),
			);
		}
		return isPage ? handlePage(request, auth, settings, workerEnv.DB) : auth.handler(request);
	},
} satisfies ExportedHandler<Env>;
