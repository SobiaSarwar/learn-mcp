import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { COMPANY_CLAIM } from "../src/auth.ts";
import worker from "../src/index.ts";
import type { ToolArguments } from "./mcp.ts";
import { callMcp, callTool, makeToken, mcpRequest } from "./mcp.ts";
import { connect, newBrowser } from "./sign-in.ts";

// Nobody may ever see, change or even notice another person's notes.

const resultSchema = z.object({
	result: z.looseObject({
		isError: z.boolean().optional(),
		content: z.array(z.object({ text: z.string() })).optional(),
		structuredContent: z.looseObject({}).optional(),
	}),
});

async function call(token: string, name: string, args: ToolArguments = {}) {
	const { result } = resultSchema.parse(await (await callTool(token, name, args)).json());
	return { ...result, text: result.content?.[0]?.text ?? "" };
}

async function save(token: string, customer: string): Promise<string> {
	const { structuredContent } = await call(token, "create_note", { customer, text: "Private" });
	return z.object({ id: z.string() }).parse(structuredContent).id;
}

const pageSchema = z.object({
	notes: z.array(z.object({ customer: z.string() })),
	nextCursor: z.string().optional(),
});

async function list(token: string, args: ToolArguments = {}) {
	const page = pageSchema.parse((await call(token, "list_notes", args)).structuredContent);
	return { customers: page.notes.map((note) => note.customer), nextCursor: page.nextCursor };
}

async function join(userId: string, companyId: string, role: string) {
	await env.DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
	)
		.bind(crypto.randomUUID(), companyId, userId, role, new Date().toISOString())
		.run();
}

// Ali has a company. Sana works there too, and also has a company of her own.
async function aliAndSana() {
	const ali = await connect(newBrowser(), "Ali");
	const sana = await connect(newBrowser(), "Sana");
	const companyId = `personal-${ali.userId}`;
	await join(sana.userId, companyId, "member");
	return {
		companyId,
		aliId: ali.userId,
		sanaId: sana.userId,
		ali: ali.tokens.access_token,
		sanaAtAlis: await makeToken(sana.userId, { [COMPANY_CLAIM]: companyId }),
		sanaAtHome: sana.tokens.access_token,
	};
}

// Reads a note through its address.
const read = async (token: string, address: string) =>
	(await callMcp(token, "resources/read", { uri: address })).text();

// Saves without the test Worker wrapper, in the same copy as the listening app.
const saveDirectly = async (token: string) => {
	const params = { name: "create_note", arguments: { customer: "A", text: "B" } };
	const response = await worker.fetch(mcpRequest(token, "tools/call", params), env);
	expect(response.status).toBe(200);
	await response.text();
};

beforeEach(async () => {
	await env.DB.prepare("DELETE FROM rateLimit").run();
});

it("saves a note under the company and the person", async () => {
	const { ali, aliId, companyId } = await aliAndSana();
	const id = await save(ali, "Hotel Lira");
	const { keys } = await env.NOTES.list({ prefix: `org:${companyId}:` });
	expect(keys.map((key) => key.name)).toEqual([`org:${companyId}:user:${aliId}:note:${id}`]);
});

it("hides a note from a colleague, from another company and from any guess of its ID", async () => {
	const { ali, sanaAtAlis, sanaAtHome } = await aliAndSana();
	const id = await save(ali, "Hotel Lira");
	const neverExisted = "8201456789012-3fa9c1d2";
	for (const token of [sanaAtAlis, sanaAtHome]) {
		expect((await list(token)).customers).toEqual([]);
		for (const tool of ["get_note", "delete_note"]) {
			const real = await call(token, tool, { id });
			const missing = await call(token, tool, { id: neverExisted });
			expect(real.isError).toBe(true);
			// Word for word the same, so the answer doesn't say that the note exists.
			expect(real.text.replace(id, "ID")).toBe(missing.text.replace(neverExisted, "ID"));
		}
	}
	// Sana's delete did nothing.
	expect((await list(ali)).customers).toEqual(["Hotel Lira"]);
});

it("hides a note's resource in the same way", async () => {
	const { ali, sanaAtAlis, sanaAtHome } = await aliAndSana();
	const uri = `note://${await save(ali, "Hotel Lira")}`;
	const missing = "note://8201456789012-3fa9c1d2";
	expect(await read(ali, uri)).toContain("Private");
	for (const token of [sanaAtAlis, sanaAtHome]) {
		const listed = await (await callMcp(token, "resources/list")).text();
		expect(listed).toContain('"resources":[]');
		expect(listed).toContain('"cacheScope":"private"');
		expect((await read(token, uri)).replaceAll(uri, "URI")).toBe(
			(await read(token, missing)).replaceAll(missing, "URI"),
		);
	}
});

it("keeps one person's notes in two companies apart", async () => {
	const { sanaAtAlis, sanaAtHome } = await aliAndSana();
	await save(sanaAtAlis, "Work customer");
	await save(sanaAtHome, "Own customer");
	expect((await list(sanaAtAlis)).customers).toEqual(["Work customer"]);
	expect((await list(sanaAtHome)).customers).toEqual(["Own customer"]);
});

it("never shows another person's notes for a borrowed or made-up cursor", async () => {
	const { ali, sanaAtAlis, aliId, companyId } = await aliAndSana();
	await save(ali, "Hotel Lira");
	await save(ali, "Hotel Lira");
	await save(sanaAtAlis, "Sana's customer");
	const { nextCursor = "" } = await list(ali, { limit: 1 });
	expect(nextCursor).not.toBe("");
	const cursors = [nextCursor, btoa(`org:${companyId}:user:${aliId}:note:`), "nonsense", "%%%"];
	for (const cursor of cursors) {
		const answer = JSON.stringify(await call(sanaAtAlis, "list_notes", { cursor }));
		expect(answer).not.toContain("Hotel Lira");
	}
});

it("doesn't tell one person's app when another person saves a note", async () => {
	const { ali, sanaAtAlis } = await aliAndSana();
	const listen = mcpRequest(sanaAtAlis, "subscriptions/listen", {
		notifications: { resourcesListChanged: true },
	});
	const stream = await worker.fetch(listen, env);
	const reader = stream.body?.getReader();
	if (!reader) {
		throw new Error("The listen request returned no stream");
	}
	const next = async () => new TextDecoder().decode((await reader.read()).value);
	expect(await next()).toContain("acknowledged");
	const signal = next();
	await saveDirectly(ali);
	expect(await Promise.race([signal, scheduler.wait(200).then(() => "quiet")])).toBe("quiet");
	await saveDirectly(sanaAtAlis);
	expect(await signal).toContain("list_changed");
	await reader.cancel();
});

it("lists the people of an admin's own company only, one page at a time", async () => {
	const { ali, sanaAtHome } = await aliAndSana();
	const first = await call(ali, "list_company_members", { limit: 1 });
	expect(first.structuredContent).toMatchObject({
		members: [{ name: "Ali", role: "admin" }],
		nextOffset: 1,
	});
	const second = await call(ali, "list_company_members", { limit: 1, offset: 1 });
	expect(second.structuredContent).toMatchObject({ members: [{ name: "Sana", role: "member" }] });
	expect(second.structuredContent).not.toHaveProperty("nextOffset");
	// Sana is the admin of her own company, and sees nobody from Ali's.
	const { structuredContent } = await call(sanaAtHome, "list_company_members");
	expect(structuredContent?.members).toMatchObject([{ name: "Sana", role: "admin" }]);
});

it("refuses a member, and an admin who has become a member", async () => {
	const { ali, sanaAtAlis, aliId, companyId } = await aliAndSana();
	const expectRefusal = async (token: string) => {
		const answer = await call(token, "list_company_members");
		expect(answer.isError).toBe(true);
		expect(answer.text).toContain("403 Forbidden");
		expect(answer.text).toContain("ask an admin");
		expect(JSON.stringify(answer)).not.toMatch(/Ali|Sana|@example/);
	};
	await expectRefusal(sanaAtAlis);
	expect((await call(ali, "list_company_members")).isError).toBeFalsy();
	await env.DB.prepare(
		"UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2",
	)
		.bind(aliId, companyId)
		.run();
	await expectRefusal(ali);
});
