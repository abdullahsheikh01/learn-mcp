import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, type NotesStore } from "../notes/store";
import { toolError, withErrorHandling } from "./errors";
import { noteIdSchema } from "./schemas";

const inputSchema = z.object({
  id: noteIdSchema().describe("The id (a UUID) of the note to delete, taken from list_notes or get_note."),
});

const outputSchema = z.object({
  id: z.string().describe("The id of the deleted note."),
  deleted: z.literal(true),
});

export function registerDeleteNote(server: McpServer, store: NotesStore, onNotesChanged: () => void): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its id. It cannot be undone. " +
        "Use this only when the user clearly asks to delete or remove a specific note. " +
        "If you don't have the note's id, call list_notes first to find it.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // the note is gone for good
        idempotentHint: true, // deleting again changes nothing more
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      withErrorHandling("delete_note", async () => {
        const deleted = await deleteNote(store, id);
        if (!deleted) {
          return toolError(
            `No note has the id ${id}, so nothing was deleted. It may already be gone. Call list_notes to see the notes and their ids.`,
          );
        }
        // Only when a note was really removed: nothing changed otherwise.
        onNotesChanged();
        return {
          content: [{ type: "text" as const, text: `Deleted note ${id}.` }],
          structuredContent: { id, deleted: true as const },
        };
      }),
  );
}
