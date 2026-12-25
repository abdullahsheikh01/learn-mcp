import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { type Connection, connect, newUser } from "./oauth";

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

// Every /mcp call now needs a token. Unless a test passes its own, calls are
// made as one test user, signed in once per test file through the real
// OAuth flow (test/oauth.ts).
let defaultConnectionPromise: Promise<Connection> | undefined;

/** The test file's default signed-in user. */
export function defaultConnection(): Promise<Connection> {
  defaultConnectionPromise ??= connect(newUser("Default"));
  return defaultConnectionPromise;
}

/**
 * Calls the Worker, trying again (up to 3 times) when Neon dropped a connection
 * or the server answered 503 "try again": over a laptop's network that happens
 * now and then, and it is not what these tests are about. Every other answer,
 * including a 401 or a tool error, comes back at once and unchanged.
 */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await exports.default.fetch(url, init);
      if (response.status !== 503 || attempt === 3) return response;
    } catch (error) {
      if (attempt === 3 || !/Connection terminated|ECONNRESET|socket/i.test(String(error))) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
  }
}

/** Sends one JSON-RPC request straight into the Worker's fetch handler. */
async function send<T>(method: string, params: Record<string, unknown>, name?: string, token?: string): Promise<T & { id: number }> {
  const id = nextId++;
  const bearer = token ?? (await defaultConnection()).accessToken;
  const response = await fetchWithRetry("http://localhost/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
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
  token?: string,
): Promise<ToolResponse<T>> {
  return send<ToolResponse<T>>("tools/call", { name, arguments: args }, name, token);
}

/** Returns the tools the server lists, as the model sees them. */
export async function listTools(token?: string): Promise<{ name: string; description?: string }[]> {
  const body = await send<{ result?: { tools: { name: string; description?: string }[] } }>("tools/list", {}, undefined, token);
  return body.result?.tools ?? [];
}

/** Any JSON-RPC reply: a result, or a protocol error such as -32602. */
export interface RpcResponse<R> {
  id: number;
  result?: R;
  error?: { code: number; message: string };
}

/**
 * Sends any MCP request, for the methods that aren't tools/call. `name` goes
 * in the Mcp-Name header: the resource URI for resources/read, the prompt
 * name for prompts/get.
 */
export function request<R>(
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  token?: string,
): Promise<RpcResponse<R>> {
  return send<RpcResponse<R>>(method, params, name, token);
}

/** An open subscriptions/listen stream, read one notification at a time. */
export interface ListenStream {
  /** Resolves with the next notification's method, or "timeout" if none arrives in time. */
  next(timeoutMs?: number): Promise<string>;
  close(): Promise<void>;
}

/**
 * Opens a subscriptions/listen stream (2026-07-28), asking for resource
 * list-changed notifications. The server answers with an SSE stream that stays
 * open, starting with notifications/subscriptions/acknowledged.
 */
export async function openListen(): Promise<ListenStream> {
  const { accessToken } = await defaultConnection();
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "subscriptions/listen",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "subscriptions/listen",
      params: { notifications: { resourcesListChanged: true }, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");

  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const pending: string[] = [];

  async function next(timeoutMs = 3000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (pending.length === 0) {
      const left = deadline - Date.now();
      if (left <= 0) return "timeout";
      const chunk = await Promise.race([
        reader.read(),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), left)),
      ]);
      if (chunk === "timeout" || chunk.done) return "timeout";
      buffer += chunk.value;
      // SSE events end with a blank line; each "data:" line holds one JSON-RPC message.
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("");
        if (data) pending.push((JSON.parse(data) as { method?: string }).method ?? "(response)");
      }
    }
    return pending.shift()!;
  }

  return { next, close: () => reader.cancel() };
}

/**
 * The first request loads the Worker module, and Vitest transforms the large
 * `agents` and Better Auth packages on the way (about 25 s on a cold run).
 * Call this in beforeAll so the tests measure the server, not the module
 * loader. It also signs in the default user, so the first test isn't slowed.
 */
export async function warmUp(): Promise<void> {
  await exports.default.fetch("http://localhost/", { headers: { host: "localhost" } });
  await defaultConnection();
}
