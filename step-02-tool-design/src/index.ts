import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes.ts";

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

// Say what is wrong and what to do next, so the model can recover by itself.
// We don't guess why the note is missing, because the tool can't know.
function noteNotFound(id: string) {
	return {
		isError: true,
		content: [
			{
				type: "text" as const,
				text: `No note was found with the ID ${id}. Use list_notes to see the notes that exist, then try again with an ID from that list.`,
			},
		],
	};
}

// Runs once per request, so no two requests ever share a server object.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

	server.registerTool(
		"create_note",
		{
			title: "Save a customer note",
			// The model reads this text to decide when to call the tool.
			description:
				"Save a customer note to Stockroom's shared notebook, where the whole sales team can read it. Use it when the user tells you about a customer's call, visit, request or complaint and wants it saved.",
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
			const note = await createNote(env.NOTES, customer, text);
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
				"List the saved customer notes, newest first, with each note's ID, customer, date and first words. Use it when the user wants to see or find notes. To read one note in full, use get_note.",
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
			const page = await listNotes(env.NOTES, limit, cursor);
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
			const note = await getNote(env.NOTES, id);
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
			const note = await deleteNote(env.NOTES, id);
			if (!note) {
				return noteNotFound(id);
			}
			return {
				content: [{ type: "text", text: `Deleted the note about ${note.customer} (ID ${id}).` }],
				structuredContent: { id, customer: note.customer },
			};
		},
	);

	return server;
}

// Created once, when the Worker starts. That is safe because the handler holds
// no request data: it only knows how to call createServer for each request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// Workers expects an object with a fetch method here, not the handler itself.
export default {
	fetch(request, workerEnv, ctx) {
		return handler(request, workerEnv, ctx);
	},
} satisfies ExportedHandler<Env>;
