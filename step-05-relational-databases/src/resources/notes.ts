import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import {
  getNote,
  InvalidCursorError,
  listNotes,
  type Note,
  type NotesStore,
  type NoteSummary,
  UnreadableNoteError,
} from "../notes/store";
import { noteIdSchema } from "../tools/schemas";

/**
 * Notes as resources: read-only data at a URI that the app (or the user,
 * through the app's attach menu) chooses to put in the conversation. Tools
 * are the model's choice; resources are the app's.
 *
 * - resources/templates/list shows the pattern note://{id}
 * - resources/list shows every note as its own resource, one page at a time
 * - resources/read returns one note as Markdown
 */

// How many notes one resources/list page holds. The same maximum page size as
// list_notes, so a page stays small enough for any client.
const PAGE_SIZE = 50;

const MIME_TYPE = "text/markdown";

/** The one place that builds a note's URI, used by the tools too. */
export function noteUri(id: string): string {
  return `note://${id}`;
}

/**
 * A note's short, readable label: the account and the date, e.g.
 * "Karachi Foods (2026-11-30)", because that is how a rep looks for a note.
 * Used for resources/list and for create_note's resource link, so both match.
 * createdAt is an ISO timestamp in UTC, so the date is the UTC date.
 */
export function noteLabel(note: Pick<NoteSummary, "account" | "createdAt">): string {
  return `${note.account} (${note.createdAt.slice(0, 10)})`;
}

/**
 * How one note appears in a client's attach menu. `name` is required and is
 * what a client shows if it ignores `title`, so both are readable.
 */
function toResource(note: NoteSummary) {
  const label = noteLabel(note);
  const kind = note.kind.replace("_", "-"); // "follow_up" reads as "follow-up"
  const article = kind === "email" ? "An" : "A"; // "An email note", "A call note"
  return {
    uri: noteUri(note.id),
    name: label,
    title: `${label}: ${note.title}`,
    description: `${article} ${kind} note for ${note.account}.`,
    mimeType: MIME_TYPE,
    annotations: { lastModified: note.createdAt },
  };
}

/** The note as a small Markdown document, the resource's content. */
function toMarkdown(note: Note): string {
  return [
    `# ${note.title}`,
    "",
    `- **Account:** ${note.account}`,
    `- **Kind:** ${note.kind}`,
    `- **Created:** ${note.createdAt}`,
    `- **Id:** ${note.id}`,
    "",
    note.body,
  ].join("\n");
}

export function registerNoteResources(server: McpServer, store: NotesStore): void {
  // Say honestly that this server does NOT send resources list-changed
  // notifications. registerResource would otherwise advertise
  // `listChanged: true`, which tells clients "keep your saved list, I'll tell
  // you when it changes". The notification is turned off until step 11 (see
  // onNotesChanged in src/index.ts), so promising it would be false.
  // Tested in claude.ai: Claude refreshes its attach menu only when the
  // connector is reconnected or its tool list is refreshed, with either value,
  // so this keeps the server honest; it doesn't change what Claude shows.
  // Set this back to true in step 11, when a Durable Object delivers the
  // notification. Must run before registerResource, which keeps a value
  // already set.
  server.server.registerCapabilities({ resources: { listChanged: false } });

  // The template tells clients the pattern, and the SDK uses it to route every
  // resources/read for note://... to the callback below. `list` is undefined
  // because the paged resources/list handler further down lists the notes.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: undefined }),
    {
      title: "Account note",
      description:
        "One note from Stockroom's account notes (a call, meeting, email or follow-up with a customer account), as Markdown.",
      mimeType: MIME_TYPE,
    },
    async (uri, { id }) => {
      // Validate the URI before touching KV (the spec says servers MUST). A
      // bad id is answered like a missing note: -32602, never empty contents.
      const parsedId = noteIdSchema().safeParse(id);
      if (!parsedId.success) throw new ResourceNotFoundError(uri.href);

      let note: Note | null;
      try {
        note = await getNote(store, parsedId.data);
      } catch (error) {
        if (error instanceof UnreadableNoteError) {
          console.error(JSON.stringify({ resource: uri.href, error: error.message }));
          throw new ProtocolError(ProtocolErrorCode.InternalError, "This note is stored in a format the server can't read.");
        }
        throw error;
      }
      if (note === null) throw new ResourceNotFoundError(uri.href);

      return { contents: [{ uri: uri.href, mimeType: MIME_TYPE, text: toMarkdown(note) }] };
    },
  );

  // The SDK's built-in resources/list asks each template for ALL its resources
  // and ignores the cursor, so it can't page. This replaces that one handler
  // (registerResource above installed it) with one that pages through KV the
  // same way list_notes does: KV's cursor goes out as nextCursor and comes back
  // as cursor. Templates and reads still use the SDK's own handlers.
  server.server.setRequestHandler("resources/list", (request) => listNoteResources(store, request.params?.cursor));
}

/** One page of note resources. Exported so the bad-cursor case can be tested. */
export async function listNoteResources(store: NotesStore, cursor?: string) {
  try {
    const page = await listNotes(store, PAGE_SIZE, cursor);
    return {
      resources: page.notes.map(toResource),
      ...(page.cursor ? { nextCursor: page.cursor } : {}),
    };
  } catch (error) {
    // The pagination spec answers a bad cursor with -32602 (Invalid Params).
    if (error instanceof InvalidCursorError) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid or expired cursor: list again without one.");
    }
    throw error;
  }
}
