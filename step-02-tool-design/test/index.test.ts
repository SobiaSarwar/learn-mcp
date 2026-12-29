import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { z } from "zod";

const PROTOCOL_VERSION = "2026-07-28";

// The parts of a reply these tests look at.
const replySchema = z.object({
	result: z.looseObject({
		isError: z.boolean().optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
		structuredContent: z.record(z.string(), z.unknown()).optional(),
		tools: z
			.array(
				z.looseObject({
					name: z.string(),
					annotations: z.record(z.string(), z.unknown()).optional(),
				}),
			)
			.optional(),
	}),
});

type ToolArguments = Record<string, string | number>;

const listSchema = z.object({
	notes: z.array(z.object({ id: z.string(), customer: z.string(), preview: z.string() })),
	nextCursor: z.string().optional(),
});

// Sends one MCP request, the way a client such as Claude would.
async function send(method: string, params: Record<string, string | ToolArguments> = {}) {
	const headers = new Headers({
		// Real HTTP clients always send Host; a direct call in a test does not.
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
	});
	if (typeof params.name === "string") {
		headers.set("Mcp-Name", params.name);
	}
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			// There is no handshake, so every request describes its client.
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
	const body = await response.text();
	expect(response.status, body).toBe(200);
	return replySchema.parse(JSON.parse(body)).result;
}

function callTool(name: string, args: ToolArguments) {
	return send("tools/call", { name, arguments: args });
}

async function saveNote(customer: string, text: string): Promise<string> {
	const result = await callTool("create_note", { customer, text });
	expect(result.isError).toBeFalsy();
	return z.object({ id: z.string() }).parse(result.structuredContent).id;
}

async function readList(args: ToolArguments = {}) {
	return listSchema.parse((await callTool("list_notes", args)).structuredContent);
}

// Every test starts with an empty notebook.
beforeEach(async () => {
	const { keys } = await env.NOTES.list();
	await Promise.all(keys.map((key) => env.NOTES.delete(key.name)));
});

it("answers an MCP discovery request at /mcp", async () => {
	const result = await send("server/discover");
	expect(result.supportedVersions).toContain(PROTOCOL_VERSION);
});

it("serves nothing outside /mcp", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(404);
});

it("lists the four notes tools, with the right safety signs", async () => {
	const { tools = [] } = await send("tools/list");
	const signs = Object.fromEntries(
		tools.map((tool) => [
			tool.name,
			[tool.annotations?.readOnlyHint === true, tool.annotations?.destructiveHint === true],
		]),
	);
	// Each pair is [only reads, can destroy].
	expect(signs).toEqual({
		create_note: [false, false],
		list_notes: [true, false],
		get_note: [true, false],
		delete_note: [false, true],
	});
});

it("saves a note and reads it back", async () => {
	const id = await saveNote("  Ali at Karachi Foods ", "Wants a price list on Friday");
	const result = await callTool("get_note", { id });
	expect(result.structuredContent).toMatchObject({
		id,
		customer: "Ali at Karachi Foods",
		text: "Wants a price list on Friday",
	});
	expect(result.content?.[0]?.text).toContain("Wants a price list on Friday");
});

it("says so when there are no notes", async () => {
	const result = await callTool("list_notes", {});
	expect(result.isError).toBeFalsy();
	expect(result.content?.[0]?.text).toBe("There are no notes yet.");
});

it("shows only the first words of a long note in the list", async () => {
	await saveNote("Sana at Lahore Traders", "late ".repeat(100));
	const { notes } = await readList();
	expect(notes[0]?.customer).toBe("Sana at Lahore Traders");
	expect(notes[0]?.preview.length).toBeLessThan(60);
});

it("lists the newest note first, one page at a time", async () => {
	for (const customer of ["First", "Second", "Third"]) {
		await saveNote(customer, "A note");
		// Notes are ordered by the millisecond, so make sure one passes.
		await scheduler.wait(5);
	}
	const page1 = await readList({ limit: 2 });
	expect(page1.notes.map((note) => note.customer)).toEqual(["Third", "Second"]);
	const page2 = await readList({ limit: 2, cursor: page1.nextCursor ?? "" });
	expect(page2.notes.map((note) => note.customer)).toEqual(["First"]);
	expect(page2.nextCursor).toBeUndefined();
});

it("deletes only the note that was asked for", async () => {
	const ali = await saveNote("Ali", "Keep me");
	const sana = await saveNote("Sana", "Delete me");
	expect((await callTool("delete_note", { id: sana })).isError).toBeFalsy();
	expect((await callTool("get_note", { id: sana })).isError).toBe(true);
	expect((await readList()).notes.map((note) => note.id)).toEqual([ali]);
});

it("says what to do next when a note is not found", async () => {
	const id = "8201456789012-3fa9c1d2";
	const results = await Promise.all([
		callTool("get_note", { id }),
		callTool("delete_note", { id }),
	]);
	for (const result of results) {
		expect(result.isError).toBe(true);
		expect(result.content?.[0]?.text).toContain(id);
		expect(result.content?.[0]?.text).toContain("list_notes");
	}
});

it("rejects input that breaks the rules", async () => {
	const badCalls: Array<[string, ToolArguments]> = [
		["create_note", { customer: "Ali" }],
		["create_note", { customer: "Ali", text: "   " }],
		["create_note", { customer: "Ali", text: "x".repeat(2001) }],
		["list_notes", { limit: 51 }],
		["get_note", { id: "Ali" }],
		["delete_note", { id: "" }],
	];
	const results = await Promise.all(badCalls.map(([name, args]) => callTool(name, args)));
	expect(results.map((result) => result.isError)).toEqual(badCalls.map(() => true));
	expect((await readList()).notes).toEqual([]);
});

it("keeps 20 notes saved at the same time separate", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `Customer ${index + 1}`);
	const ids = await Promise.all(names.map((name) => saveNote(name, "A note")));
	expect(new Set(ids).size).toBe(20);
	const { notes } = await readList();
	expect(notes.map((note) => note.customer).toSorted()).toEqual(names.toSorted());
});
