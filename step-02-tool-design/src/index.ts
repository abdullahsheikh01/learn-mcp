import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerTools } from "./tools";

/**
 * Factory: builds a brand-new MCP server for ONE request.
 *
 * The handler calls this on every request, so nothing a request does can
 * leak into the next one, and any copy of the Worker can answer any request.
 * Tools are registered here, fresh each time (see src/tools/). Their data
 * lives in the NOTES KV namespace, never in this Worker's memory.
 */
// Server instructions: what this server is for, which clients may show the
// model. They describe the server; they don't tell the model how to behave.
const INSTRUCTIONS =
  "Stockroom's account notes: the sales team's shared notes on customer accounts (calls, meetings, emails and follow-ups). " +
  "Notes saved here can be listed, read and deleted by the notes tools; they are separate from any memory the AI client keeps.";

function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  // The factory isn't given `env`, so the bindings come from Cloudflare's
  // `env` import, which holds the same bindings as the fetch handler's `env`.
  registerTools(server, env.NOTES);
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
