import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import worker from "../src/index.ts";
import { connect, newBrowser } from "./sign-in.ts";

const PROTOCOL_VERSION = "2026-07-28";
// The code the MCP spec asks for when a resource doesn't exist.
const RESOURCE_NOT_FOUND = -32_602;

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
type Params = Record<string, string | ToolArguments | Record<string, boolean>>;

const resourceListSchema = z.object({
	resources: z.array(
		z.object({
			uri: z.string(),
			name: z.string(),
			title: z.string(),
			description: z.string(),
			mimeType: z.string(),
		}),
	),
	ttlMs: z.number(),
	cacheScope: z.string(),
});

const listSchema = z.object({
	notes: z.array(z.object({ id: z.string(), customer: z.string(), preview: z.string() })),
	nextCursor: z.string().optional(),
});

// One person signs in before the tests, and every request carries their token.
let token = "";

beforeAll(async () => {
	token = (await connect(newBrowser())).tokens.access_token;
});

// Builds one MCP request, the way a client such as Claude would.
function mcpRequest(method: string, params: Params = {}) {
	const headers = new Headers({
		// Real HTTP clients always send Host; a direct call in a test does not.
		Host: "localhost",
		Authorization: `Bearer ${token}`,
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
	return new Request<unknown, IncomingRequestCfProperties>("http://localhost/mcp", {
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
}

function post(method: string, params: Params = {}): Promise<Response> {
	return exports.default.fetch(mcpRequest(method, params));
}

async function send(method: string, params: Params = {}) {
	const response = await post(method, params);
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

async function readResources() {
	return resourceListSchema.parse(await send("resources/list"));
}

async function readMissingResource(uri: string) {
	const response = await post("resources/read", { uri });
	return z
		.object({ error: z.object({ code: z.number(), message: z.string() }) })
		.parse(await response.json()).error;
}

// Workers won't let one request finish a read that another is waiting on, and in
// a test of an open stream the test is the client too. Calling the Worker
// directly keeps the stream and the tool calls in one place.
function direct(method: string, params: Params) {
	return worker.fetch(mcpRequest(method, params), env);
}

async function promptText(args: ToolArguments): Promise<string> {
	const { messages } = await send("prompts/get", { name: "summarize_notes", arguments: args });
	const [message] = z
		.array(z.object({ role: z.literal("user"), content: z.object({ text: z.string() }) }))
		.length(1)
		.parse(messages);
	return message?.content.text ?? "";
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

it("lists the tools, with the right safety signs", async () => {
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
		list_company_members: [true, false],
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

it("offers one resource template for notes", async () => {
	const result = await send("resources/templates/list");
	expect(result.resourceTemplates).toMatchObject([{ uriTemplate: "note://{id}" }]);
});

it("lists a note as a resource and reads its full text", async () => {
	const text = "Wants a price list on Friday. ".repeat(10).trim();
	const id = await saveNote("Hotel Lira", text);
	const { resources, ttlMs, cacheScope } = await readResources();
	expect(resources).toHaveLength(1);
	expect(resources[0]).toMatchObject({ uri: `note://${id}`, mimeType: "text/plain" });
	expect(resources[0]?.title).toMatch(/^Hotel Lira, \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
	// The list carries only the first words; reading the resource gives the rest.
	expect(resources[0]?.description.length).toBeLessThan(60);
	expect([ttlMs, cacheScope]).toEqual([10_000, "private"]);

	const result = await send("resources/read", { uri: `note://${id}` });
	// The first line says who and when, for apps that don't pass on the title.
	expect(result.contents).toEqual([
		{ uri: `note://${id}`, mimeType: "text/plain", text: `${resources[0]?.title}\n${text}` },
	]);
	expect([result.ttlMs, result.cacheScope]).toEqual([60_000, "private"]);
});

it("lists two notes about one customer separately, newest first", async () => {
	const first = await saveNote("Hotel Lira", "First call");
	await scheduler.wait(5);
	const second = await saveNote("Hotel Lira", "Second call");
	const { resources } = await readResources();
	expect(resources.map((resource) => resource.uri)).toEqual([
		`note://${second}`,
		`note://${first}`,
	]);
	expect(resources.map((resource) => resource.description)).toEqual(["Second call", "First call"]);
});

it("lists at most 50 resources, and an older note can still be read", async () => {
	const oldest = await saveNote("Oldest", "Still here");
	await scheduler.wait(5);
	await Promise.all(Array.from({ length: 50 }, () => saveNote("Newer", "A note")));
	const uris = (await readResources()).resources.map((resource) => resource.uri);
	expect(uris).toHaveLength(50);
	expect(uris).not.toContain(`note://${oldest}`);
	const result = await send("resources/read", { uri: `note://${oldest}` });
	expect(result.contents).toMatchObject([
		{ text: expect.stringMatching(/^Oldest, .+\nStill here$/) },
	]);
});

it("gives a not-found error for a missing or malformed address", async () => {
	for (const uri of ["note://8201456789012-3fa9c1d2", "note://Ali"]) {
		const error = await readMissingResource(uri);
		expect(error.code).toBe(RESOURCE_NOT_FOUND);
		expect(error.message).toContain(uri);
		expect(error.message).toContain("List the resources again");
	}
});

it("removes a deleted note from the resources", async () => {
	const id = await saveNote("Hotel Lira", "Delete me");
	await callTool("delete_note", { id });
	expect((await readResources()).resources).toEqual([]);
	expect((await readMissingResource(`note://${id}`)).code).toBe(RESOURCE_NOT_FOUND);
});

it("tells listening clients when a note is created or really deleted", async () => {
	const tool = async (name: string, args: ToolArguments) => {
		const response = await direct("tools/call", { name, arguments: args });
		return replySchema.parse(await response.json()).result;
	};
	const signal = "notifications/resources/list_changed";
	const stream = await direct("subscriptions/listen", {
		notifications: { resourcesListChanged: true },
	});
	if (!stream.body) {
		throw new Error("The listen request returned no stream");
	}
	const reader = stream.body.getReader();
	const next = async () => new TextDecoder().decode((await reader.read()).value);
	expect(await next()).toContain("notifications/subscriptions/acknowledged");

	const saved = await tool("create_note", { customer: "Hotel Lira", text: "A note" });
	const id = String(saved.structuredContent?.id);
	expect(await next()).toContain(signal);
	expect((await tool("delete_note", { id })).isError).toBeFalsy();
	expect(await next()).toContain(signal);

	// Nothing is left to delete, so nothing changed and no signal may follow.
	expect((await tool("delete_note", { id })).isError).toBe(true);
	const quiet = scheduler.wait(200).then(() => "quiet");
	expect(await Promise.race([next(), quiet])).toBe("quiet");
	await reader.cancel();
});

it("offers one prompt, with an optional tag", async () => {
	const { prompts } = await send("prompts/list");
	expect(prompts).toMatchObject([{ name: "summarize_notes", arguments: [{ name: "tag" }] }]);
	expect(prompts).not.toMatchObject([{ arguments: [{ required: true }] }]);
});

it("asks for a summary of the notes about a tag", async () => {
	expect(await promptText({ tag: " issues " })).toBe(
		'Summarize my customer notes about "issues". Use `list_notes` to see the notes, going through every page, and `get_note` to read them in full and find the ones that match. The list shows only the first words of each note, so don\'t decide from the list alone. If notes are already attached to this chat, use those too. Group the summary by customer, with dates. If no note matches, say so.',
	);
});

it("asks for a summary of all the notes when the tag is missing or empty", async () => {
	const text = await promptText({});
	expect(text).toBe(
		"Summarize all my customer notes. Use `list_notes` to see the notes, going through every page, and `get_note` to read each one in full. If notes are already attached to this chat, use those too. Group the summary by customer, with dates. If there are no notes, say so.",
	);
	expect(await promptText({ tag: "" })).toBe(text);
	expect(await promptText({ tag: "   " })).toBe(text);
});

it("rejects a tag that is too long", async () => {
	const response = await post("prompts/get", {
		name: "summarize_notes",
		arguments: { tag: "x".repeat(51) },
	});
	expect(await response.json()).toMatchObject({ error: { code: -32_602 } });
});
