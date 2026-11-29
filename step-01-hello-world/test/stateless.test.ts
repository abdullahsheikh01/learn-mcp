import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries the protocol
// version, the client's capabilities and its info in params._meta, and the
// method in the Mcp-Method header.
const PROTOCOL_VERSION = "2026-07-28";
const meta = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

interface GreetResponse {
  id: number;
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: { greeting: string };
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

/** Sends one tools/call for `greet` straight into the Worker's fetch handler. */
async function callGreet(id: number, name: string): Promise<GreetResponse> {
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
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  // A simple tool call is answered as one plain JSON body, not an SSE stream.
  expect(response.headers.get("content-type")).toContain("application/json");
  return (await response.json()) as GreetResponse;
}

describe("stateless /mcp server", () => {
  // The first request loads the Worker module, and Vitest transforms the large
  // `agents` package on the way (about 25 s on a cold run). Warm it up once so
  // the real test measures the server, not the module loader.
  beforeAll(async () => {
    await exports.default.fetch("http://localhost/");
  }, 120_000);

  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer-${String(i + 1).padStart(2, "0")}`);

    // Fire all 20 at once, so the requests overlap inside the same isolate.
    const responses = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    responses.forEach((response, i) => {
      const name = names[i]!;
      expect(response.error).toBeUndefined();
      expect(response.id).toBe(i + 1); // the reply went back to the right request
      expect(response.result?.isError).toBeFalsy();

      const text = response.result?.content[0]?.text ?? "";
      expect(text).toContain(name);
      expect(response.result?.structuredContent?.greeting).toContain(name);

      // No other request's name leaked into this response.
      for (const other of names) {
        if (other !== name) expect(text).not.toContain(other);
      }
    });
  });
});
