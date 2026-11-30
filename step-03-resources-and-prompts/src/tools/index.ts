import type { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./create-note";
import { registerDeleteNote } from "./delete-note";
import { registerGetNote } from "./get-note";
import { registerListNotes } from "./list-notes";

// One place that registers every tool, called by the per-request factory.
// The KV namespace is passed in, so no tool reaches for global state.
// `onNotesChanged` is called after a note is created or deleted, so clients
// can be told the resource list changed (see src/index.ts).
export function registerTools(server: McpServer, notes: KVNamespace, onNotesChanged: () => void): void {
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes, onNotesChanged);
  registerDeleteNote(server, notes, onNotesChanged);
}
