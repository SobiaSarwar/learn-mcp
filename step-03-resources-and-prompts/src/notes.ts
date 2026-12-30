// All reading and writing of notes happens here, so the tools never touch the
// storage directly.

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

const PREFIX = "note:";
const PREVIEW_LENGTH = 50;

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

export async function createNote(kv: KVNamespace, customer: string, text: string): Promise<Note> {
	const now = Date.now();
	const note: Note = {
		id: newId(now),
		customer,
		createdAt: new Date(now).toISOString(),
		text,
	};
	// Metadata comes back with the list of keys, so listing the notes doesn't
	// have to open every one of them.
	await kv.put(PREFIX + note.id, JSON.stringify(note), {
		metadata: { customer, createdAt: note.createdAt, preview: makePreview(text) },
	});
	return note;
}

export async function listNotes(kv: KVNamespace, limit: number, cursor?: string) {
	const page = await kv.list<Omit<NoteSummary, "id">>({ prefix: PREFIX, limit, cursor });
	const notes: Array<NoteSummary> = page.keys.map((key) => ({
		id: key.name.slice(PREFIX.length),
		customer: key.metadata?.customer ?? "",
		createdAt: key.metadata?.createdAt ?? "",
		preview: key.metadata?.preview ?? "",
	}));
	return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

export function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
	return kv.get<Note>(PREFIX + id, "json");
}

// Returns the deleted note, or null when there was nothing to delete. KV itself
// reports success either way, so we look first.
export async function deleteNote(kv: KVNamespace, id: string): Promise<Note | null> {
	const note = await getNote(kv, id);
	if (note) {
		await kv.delete(PREFIX + id);
	}
	return note;
}
