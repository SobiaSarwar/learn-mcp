import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// A BAD tool, written badly on purpose. Nothing imports this file, so the
// server never offers it. TOOL-DESIGN.md compares it with create_note.
export function registerBadTool(server: McpServer) {
	server.registerTool(
		// The name says nothing about notes or customers, and there is no description.
		"do_it",
		{
			// Everything is optional and "data" accepts any text, so an empty call passes.
			inputSchema: z.object({ data: z.string().optional() }),
		},
		// The answer has no ID, so the model can't open or delete what it just saved.
		() => ({ content: [{ type: "text", text: "ok" }] }),
	);
}
