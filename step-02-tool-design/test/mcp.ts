import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries the protocol
// version, the client's capabilities and its info in params._meta, and the
// method in the Mcp-Method header.
const PROTOCOL_VERSION = "2026-07-28";
const meta = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

export interface ToolResponse<T = Record<string, unknown>> {
  id: number;
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: T;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

let nextId = 1;

/** Sends one JSON-RPC request straight into the Worker's fetch handler. */
async function send<T>(method: string, params: Record<string, unknown>, name?: string): Promise<T & { id: number }> {
  const id = nextId++;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real HTTP client always sends Host. exports.default.fetch calls the
      // Worker directly and doesn't, and the handler's DNS-rebinding guard
      // refuses localhost requests without it (403 "Missing Host header").
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
  });
  expect(response.status).toBe(200);
  // A simple request is answered as one plain JSON body, not an SSE stream.
  expect(response.headers.get("content-type")).toContain("application/json");
  const body = (await response.json()) as T & { id: number };
  expect(body.id).toBe(id); // the reply went back to the right request
  return body;
}

/** Sends one tools/call. */
export function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResponse<T>> {
  return send<ToolResponse<T>>("tools/call", { name, arguments: args }, name);
}

/** Returns the tools the server lists, as the model sees them. */
export async function listTools(): Promise<{ name: string; description?: string }[]> {
  const body = await send<{ result?: { tools: { name: string; description?: string }[] } }>("tools/list", {});
  return body.result?.tools ?? [];
}

/**
 * The first request loads the Worker module, and Vitest transforms the large
 * `agents` package on the way (about 25 s on a cold run). Call this in
 * beforeAll so the tests measure the server, not the module loader.
 */
export async function warmUp(): Promise<void> {
  await exports.default.fetch("http://localhost/");
}
