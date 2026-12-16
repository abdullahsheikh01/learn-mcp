import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote, LIMITS, type NotesStore, noteKind, noteSchema } from "../notes/store";
import { noteLabel, noteUri } from "../resources/notes";
import { withErrorHandling } from "./errors";
import { requiredTextSchema } from "./schemas";

// Every field is required and trimmed, so the model can't save an empty or
// endless note. Length limits match what the store can hold.
const inputSchema = z.object({
  title: requiredTextSchema(LIMITS.title).describe(
    `A short headline for the note, up to ${LIMITS.title} characters, e.g. "Price list requested".`,
  ),
  account: requiredTextSchema(LIMITS.account).describe(
    `The customer account (company) the note is about, up to ${LIMITS.account} characters, e.g. "Karachi Foods".`,
  ),
  kind: noteKind.describe(
    "What the note records: \"call\", \"meeting\" or \"email\" for a contact with the customer, \"follow_up\" for something to do later, \"general\" for anything else.",
  ),
  body: requiredTextSchema(LIMITS.body).describe(
    `The note itself, up to ${LIMITS.body} characters, e.g. "Spoke to Ali. Wants the new price list by Friday."`,
  ),
});

const outputSchema = noteSchema;

export function registerCreateNote(server: McpServer, store: NotesStore, onNotesChanged: () => void): void {
  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        // Says what the store IS (Stockroom's account notes), so the
        // model can tell it apart from a client's own memory feature. It
        // describes; it never tells the model to prefer this tool.
        "Save a new note to Stockroom's account notes: the signed-in user's own record of contacts with customer accounts, " +
        "such as a call, meeting, email or follow-up. " +
        "Use this when the user wants to log, record or note a customer interaction or a task for a customer account. " +
        "Saved notes can then be found with list_notes, read with get_note and removed with delete_note. " +
        "Each call creates a separate note; there is no edit tool, so check the details with the user if they are unclear. " +
        "Returns the saved note with its new id.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false, // adds a note, never overwrites one
        idempotentHint: false, // calling twice saves two notes
        openWorldHint: false,
      },
    },
    async (input) =>
      withErrorHandling("create_note", async () => {
        const note = await createNote(store, input);
        // Only after the write succeeded: the resource list now has one more note.
        onNotesChanged();
        return {
          content: [
            { type: "text" as const, text: `Saved note "${note.title}" for ${note.account}, id ${note.id}.` },
            // A link to the new note's resource, so the client can show or
            // attach it without another call.
            {
              type: "resource_link" as const,
              uri: noteUri(note.id),
              name: noteLabel(note),
              mimeType: "text/markdown",
            },
          ],
          structuredContent: note,
        };
      }),
  );
}
