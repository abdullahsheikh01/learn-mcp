import type { McpServer } from "@modelcontextprotocol/server";
import type { CallerContext } from "../auth/identity";
import type { NotesStore } from "../notes/store";
import { registerCreateNote } from "./create-note";
import { registerDeleteNote } from "./delete-note";
import { registerGetNote } from "./get-note";
import { registerListCompanyMembers } from "./list-company-members";
import { registerListNotes } from "./list-notes";

// One place that registers every tool, called by the per-request factory.
// The notes store is already limited to the caller's own notes in their
// company, so no tool can reach anyone else's. `onNotesChanged` is called
// after a note is created or deleted (see src/index.ts).
export function registerTools(
  server: McpServer,
  notes: NotesStore,
  onNotesChanged: () => void,
  caller: CallerContext,
): void {
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes, onNotesChanged);
  registerDeleteNote(server, notes, onNotesChanged);
  registerListCompanyMembers(server, caller);
}
