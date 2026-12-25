import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Runs once per request, so no two requests ever share a server object.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			// The model reads this text to decide when to call the tool.
			description:
				"Return a friendly greeting for one person. Use it when the user asks to greet or say hello to someone by name.",
			inputSchema: z.object({
				name: z.string().trim().min(1).max(100).describe("The person's name, for example Ayesha"),
			}),
			outputSchema: z.object({ greeting: z.string() }),
			// Only reads, and touches nothing outside this server.
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom.`;
			// Text is for reading; structuredContent is the same answer as data.
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Return the current date and time in one timezone. Use it when the user asks what time or date it is now. Pass the user's timezone if you know it, or the timezone of the place they ask about; without one, the result is in UTC.",
			inputSchema: z.object({
				timezone: z
					.string()
					.trim()
					.max(64)
					.default("UTC")
					.describe("IANA timezone name, for example Asia/Karachi. Defaults to UTC."),
			}),
			outputSchema: z.object({
				timezone: z.string(),
				localTime: z.string().describe("The time in that timezone, for people to read"),
				utcTime: z.string().describe("The same moment in UTC, in ISO 8601 format"),
			}),
			// The answer changes on every call, but the tool still changes nothing.
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ timezone }) => {
			const now = new Date();
			let localTime: string;
			try {
				localTime = now.toLocaleString("en-GB", {
					timeZone: timezone,
					dateStyle: "full",
					timeStyle: "long",
				});
			} catch {
				// Say how to fix it, so the model can correct itself and call again.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${timezone}" is not a valid timezone. Use an IANA name such as Asia/Karachi, Europe/London or UTC.`,
						},
					],
				};
			}
			return {
				content: [{ type: "text", text: `The time in ${timezone} is ${localTime}.` }],
				structuredContent: { timezone, localTime, utcTime: now.toISOString() },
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
	fetch(request, env, ctx) {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
