import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerTools } from "./tools";

// Server instructions: what this server is for, which clients may show the
// model. They describe the server; they don't tell the model how to behave.
const INSTRUCTIONS =
  "Stockroom's account notes: the sales team's shared notes on customer accounts (calls, meetings, emails and follow-ups). " +
  "Notes saved here can be listed, read and deleted by the notes tools; they are separate from any memory the AI client keeps. " +
  "Each note is also a note:// resource that can be attached to a conversation, and the summarize_notes prompt asks for a weekly summary.";

// Called by create_note and delete_note after a note really changed, so
// clients can be told the resource list changed. TURNED OFF ON PURPOSE.
//
// The step asks for handler.notify.resourcesChanged() here. With no protocol
// sessions, a server can only push to a client holding a subscriptions/listen
// stream open, and notify publishes on the handler's in-memory event bus. On
// Workers that delivers nothing: the listen stream belongs to the request that
// opened it, and writing to it from create_note's request throws "Cannot
// perform I/O on behalf of a different request", an unhandled rejection that
// would be logged on every write while a client listens.
//
// That's fine for this step: list-changed is only a hint to list again, and
// clients re-list anyway. Step 11 gives the listen streams one owner, a
// Durable Object that holds them and receives each change; turn this back on
// then, sending the change to that Durable Object instead of handler.notify.
// Found in the workerd tests (test/resources-prompts.test.ts); not yet checked
// on the deployed Worker.
const onNotesChanged = (): void => {};

/**
 * Factory: builds a brand-new MCP server for ONE request.
 *
 * The handler calls this on every request, so nothing a request does can
 * leak into the next one, and any copy of the Worker can answer any request.
 * The tools, resources and prompt are registered here, fresh each time. Their
 * data lives in the NOTES KV namespace, never in this Worker's memory.
 */
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  // The factory isn't given `env`, so the bindings come from Cloudflare's
  // `env` import, which holds the same bindings as the fetch handler's `env`.
  // All three primitives: tools (model's choice), resources (app's choice)
  // and a prompt (user's choice).
  registerTools(server, env.NOTES, onNotesChanged);
  registerNoteResources(server, env.NOTES);
  registerSummarizeNotes(server);
  return server;
}

// The one path clients connect to. Used by the handler and the 404 check below.
const MCP_PATH = "/mcp";

// Created once when the Worker starts. It holds no request data, only the
// factory above.
const handler = createMcpHandler(createServer, { route: MCP_PATH });

// Wrapped in an object with `fetch`: Wrangler treats a function default export
// as a WorkerEntrypoint class, so the handler can't be exported directly.
export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname !== MCP_PATH) {
      return new Response(`The MCP endpoint is at ${MCP_PATH}\n`, { status: 404 });
    }
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
