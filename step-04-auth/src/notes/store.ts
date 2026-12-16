import { z } from "zod";

/**
 * The notes store: every read and write of Workers KV goes through here, so
 * the tools never build KV keys or parse stored JSON themselves.
 */

// What kind of contact the note records. An enum, not free text, so the model
// picks from a fixed list and notes can be filtered reliably later.
export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "general"] as const;
export const noteKind = z.enum(NOTE_KINDS, {
  error: `must be one of: ${NOTE_KINDS.join(", ")}. Use "general" if none fits.`,
});
export type NoteKind = z.infer<typeof noteKind>;

// Limits shared by the tool schemas and the stored shape. Title and account
// are kept short because they also go into KV metadata, which is capped at
// 1,024 bytes per key.
export const LIMITS = {
  title: 100,
  account: 80,
  body: 2000,
} as const;

export const noteSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  account: z.string(),
  kind: noteKind,
  body: z.string(),
  createdAt: z.iso.datetime(),
});
export type Note = z.infer<typeof noteSchema>;

// The summary kept in KV metadata, so listing never has to fetch every value.
export const noteSummarySchema = noteSchema.omit({ body: true });
export type NoteSummary = z.infer<typeof noteSummarySchema>;

// Errors the tools turn into messages the model can act on (src/tools/errors.ts).
export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid or expired list cursor");
    this.name = "InvalidCursorError";
  }
}

export class UnreadableNoteError extends Error {
  constructor(readonly id: string) {
    super(`Stored note ${id} does not match the note shape`);
    this.name = "UnreadableNoteError";
  }
}

/** Whose notes: the company and the user, both from the verified token. */
export interface NoteOwner {
  orgId: string;
  userId: string;
}

/** The KV namespace plus the owner every read and write is limited to. */
export interface NotesStore {
  kv: KVNamespace;
  owner: NoteOwner;
}

/**
 * The one place that builds a key prefix: org:<orgId>:user:<userId>:note:.
 * Every key starts with the company, then the user, so listing this prefix
 * can only ever return this user's notes in this company. An ID containing
 * ":" could make one owner's prefix look like another's, so it is refused.
 */
export function notePrefix(owner: NoteOwner): string {
  for (const id of [owner.orgId, owner.userId]) {
    if (id.length === 0 || id.includes(":")) throw new Error("Invalid owner id for a note key");
  }
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

const keyFor = (owner: NoteOwner, id: string): string => `${notePrefix(owner)}${id}`;

export async function createNote(
  { kv, owner }: NotesStore,
  input: Pick<Note, "title" | "account" | "kind" | "body">,
): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...input };
  const { body: _body, ...summary } = note;
  await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

/** Returns the note, or null if no note has this id. */
export async function getNote({ kv, owner }: NotesStore, id: string): Promise<Note | null> {
  const stored = await kv.get(keyFor(owner, id), "text");
  if (stored === null) return null;
  // Data from storage is still checked: a bad record should fail clearly here,
  // not as a confusing error deeper in a tool.
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    throw new UnreadableNoteError(id);
  }
  const parsed = noteSchema.safeParse(value);
  if (!parsed.success) throw new UnreadableNoteError(id);
  return parsed.data;
}

/** Deletes the note. Returns false if it didn't exist. */
export async function deleteNote({ kv, owner }: NotesStore, id: string): Promise<boolean> {
  const key = keyFor(owner, id);
  // KV's delete succeeds even for a missing key, so check first to tell the
  // model when it used a wrong id.
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}

export interface NotePage {
  notes: NoteSummary[];
  /** Pass back to get the next page; absent on the last page. */
  cursor?: string;
}

export async function listNotes({ kv, owner }: NotesStore, limit: number, cursor?: string): Promise<NotePage> {
  let page: KVNamespaceListResult<NoteSummary>;
  try {
    page = await kv.list<NoteSummary>({ prefix: notePrefix(owner), limit, cursor });
  } catch (error) {
    // KV rejects a cursor it didn't issue. Without a cursor, a failure is a
    // real store problem, so let it through to the general handler.
    if (cursor) throw new InvalidCursorError();
    throw error;
  }
  const notes = page.keys
    .map((key) => noteSummarySchema.safeParse(key.metadata))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data)
    // KV lists keys in key order, which is random for UUIDs: show newest first.
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return page.list_complete ? { notes } : { notes, cursor: page.cursor };
}
