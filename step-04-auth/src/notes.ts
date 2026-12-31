// All reading and writing of notes happens here, so the tools never touch the
// storage directly. Every function asks who the caller is and reaches only their
// own notes.

import type { Caller } from "./identity.ts";

export interface NoteSummary {
	id: string;
	customer: string;
	createdAt: string;
	preview: string;
}

export interface Note {
	id: string;
	customer: string;
	createdAt: string;
	text: string;
}

const PREVIEW_LENGTH = 50;

// Where one person's notes in one company live. Every key is made here and
// nowhere else, so nobody can reach a note outside their own part. Another
// person's note ID simply isn't there, like an ID that never existed.
export function notesPrefix({ companyId, userId }: Caller): string {
	return `org:${companyId}:user:${userId}:note:`;
}

// KV lists keys in alphabetical order. Counting down from a far-away date gives
// newer notes smaller IDs, so the newest note always comes first.
const FAR_FUTURE = 9_999_999_999_999;

function newId(now: number): string {
	return `${FAR_FUTURE - now}-${crypto.randomUUID().slice(0, 8)}`;
}

function makePreview(text: string): string {
	// Array.from keeps an emoji whole; cutting the string directly could split one.
	const characters = Array.from(text);
	return characters.length <= PREVIEW_LENGTH
		? text
		: `${characters.slice(0, PREVIEW_LENGTH).join("")}…`;
}

export async function createNote(
	kv: KVNamespace,
	caller: Caller,
	customer: string,
	text: string,
): Promise<Note> {
	const now = Date.now();
	const note: Note = {
		id: newId(now),
		customer,
		createdAt: new Date(now).toISOString(),
		text,
	};
	// Metadata comes back with the list of keys, so listing the notes doesn't
	// have to open every one of them.
	await kv.put(notesPrefix(caller) + note.id, JSON.stringify(note), {
		metadata: { customer, createdAt: note.createdAt, preview: makePreview(text) },
	});
	return note;
}

export async function listNotes(kv: KVNamespace, caller: Caller, limit: number, cursor?: string) {
	const prefix = notesPrefix(caller);
	const page = await kv.list<Omit<NoteSummary, "id">>({ prefix, limit, cursor });
	// The cursor comes from outside. KV already lists this prefix only; checking
	// again means that a made-up cursor can never bring in somebody else's note.
	const ownKeys = page.keys.filter((key) => key.name.startsWith(prefix));
	const notes: Array<NoteSummary> = ownKeys.map((key) => ({
		id: key.name.slice(prefix.length),
		customer: key.metadata?.customer ?? "",
		createdAt: key.metadata?.createdAt ?? "",
		preview: key.metadata?.preview ?? "",
	}));
	return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

export function getNote(kv: KVNamespace, caller: Caller, id: string): Promise<Note | null> {
	return kv.get<Note>(notesPrefix(caller) + id, "json");
}

// Returns the deleted note, or null when there was nothing to delete. KV itself
// reports success either way, so we look first.
export async function deleteNote(
	kv: KVNamespace,
	caller: Caller,
	id: string,
): Promise<Note | null> {
	const note = await getNote(kv, caller, id);
	if (note) {
		await kv.delete(notesPrefix(caller) + id);
	}
	return note;
}
