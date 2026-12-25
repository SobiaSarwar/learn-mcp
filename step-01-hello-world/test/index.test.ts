import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { z } from "zod";

const PROTOCOL_VERSION = "2026-07-28";

// The parts of a reply these tests look at.
const replySchema = z.object({
	result: z.looseObject({
		isError: z.boolean().optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
		structuredContent: z.record(z.string(), z.string()).optional(),
		tools: z.array(z.looseObject({ name: z.string() })).optional(),
	}),
});

// Sends one MCP request, the way a client such as Claude would.
async function send(method: string, params: Record<string, string | Record<string, string>> = {}) {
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

function callTool(name: string, args: Record<string, string>) {
	return send("tools/call", { name, arguments: args });
}

it("answers an MCP discovery request at /mcp", async () => {
	const result = await send("server/discover");
	expect(result.supportedVersions).toContain(PROTOCOL_VERSION);
});

it("serves nothing outside /mcp", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(404);
});

it("lists both tools", async () => {
	const result = await send("tools/list");
	expect(result.tools?.map((tool) => tool.name).toSorted()).toEqual(["get_time", "greet"]);
});

it("greets someone by name, ignoring spaces around it", async () => {
	const result = await callTool("greet", { name: "  Ayesha " });
	expect(result.isError).toBeFalsy();
	expect(result.structuredContent?.greeting).toBe("Hello, Ayesha! Welcome to Stockroom.");
});

it("rejects a greeting with no name", async () => {
	const result = await callTool("greet", {});
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("name");
});

it("gives the time in UTC when no timezone is sent", async () => {
	const before = Date.now();
	const result = await callTool("get_time", {});
	expect(result.structuredContent?.timezone).toBe("UTC");
	const time = Date.parse(result.structuredContent?.utcTime ?? "");
	// Close to now, with a minute to spare for a slow computer.
	expect(Math.abs(time - before)).toBeLessThan(60_000);
});

it("gives the time in the timezone that was asked for", async () => {
	const result = await callTool("get_time", { timezone: "Asia/Karachi" });
	expect(result.structuredContent?.timezone).toBe("Asia/Karachi");
	// Karachi is always 5 hours ahead of UTC.
	expect(result.structuredContent?.localTime).toContain("GMT+5");
});

it("explains how to fix an invalid timezone", async () => {
	const result = await callTool("get_time", { timezone: "Karachi" });
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("Asia/Karachi");
});

// Each request must get its own answer, even when many arrive together.
it("keeps 20 requests sent at the same time separate", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `Person ${index + 1}`);
	const results = await Promise.all(names.map((name) => callTool("greet", { name })));
	const greetings = results.map((result) => result.structuredContent?.greeting);
	expect(greetings).toEqual(names.map((name) => `Hello, ${name}! Welcome to Stockroom.`));
});
