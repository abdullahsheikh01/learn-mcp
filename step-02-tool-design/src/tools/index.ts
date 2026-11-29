import type { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./create-note";
import { registerDeleteNote } from "./delete-note";
import { registerGetNote } from "./get-note";
import { registerListNotes } from "./list-notes";

// One place that registers every tool, called by the per-request factory.
// The KV namespace is passed in, so no tool reaches for global state.
export function registerTools(server: McpServer, notes: KVNamespace): void {
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes);
  registerDeleteNote(server, notes);
}
