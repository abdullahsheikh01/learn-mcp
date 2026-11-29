Live MCP URL: https://learn-mcp-step-01.abdullah6601.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served over Streamable HTTP at `/mcp` with no auth.

## How it works

- `src/index.ts` creates the handler once (`createMcpHandler` from `agents/mcp/server`) and gives it a factory, `createServer()`, that builds a new `McpServer` and registers the tools **on every request**. Nothing about a request is kept in module scope, so any copy of the Worker can answer any request.
- `src/tools/` has one file per tool, each with a Zod input and output schema and annotations (both are read-only). `get_time` returns a clear `isError` result for an unknown time zone instead of throwing.
- Any path other than `/mcp` returns a 404 with a hint.

## Run locally

```bash
npm install
npm run dev        # http://localhost:8787/mcp
```

Inspect it with the MCP Inspector (in a second terminal):

```bash
npx @modelcontextprotocol/inspector@2.17.0
```

Add a server with transport **Streamable HTTP** and URL `http://localhost:8787/mcp`, connect, then **Tools → List Tools**. From the terminal instead:

```bash
npx @modelcontextprotocol/inspector@2.17.0 --cli http://localhost:8787/mcp --method tools/call --tool-name greet --tool-arg name=Ayesha
```

## Test

```bash
npm run typecheck  # wrangler types, then tsc for src/ and test/
npm test           # Vitest inside workerd (@cloudflare/vitest-plugin)
```

`test/stateless.test.ts` sends 20 concurrent `greet` calls with different names and checks that each response carries its own name and id. Things I learned writing it:

- The first request in a test run takes about 25 s, because Vitest transforms the `agents` package; a `beforeAll` warm-up handles it.
- `exports.default.fetch` sends no `Host` header, and the handler's DNS-rebinding guard rejects localhost requests without one (403), so the test sets `host: localhost`.
- With a pure tool like `greet`, the test still passes if one shared `McpServer` is used at module level. Sharing becomes a real bug once a request brings its own context (the signed-in user and company from step 4, per-company tools later): a module-level "current user" races between concurrent requests and can leak one tenant's data to another.

## Deploy

```bash
npx wrangler login   # or: export CLOUDFLARE_API_TOKEN=... (Edit Cloudflare Workers template, this terminal only)
npm run deploy
```

The Worker is `learn-mcp-step-01`, so the URL is `https://learn-mcp-step-01.<workers.dev subdomain>.workers.dev/mcp`. The subdomain is set once per account and every later step reuses it.

## Connect clients

- **claude.ai / Claude Desktop:** Settings → Connectors → Add custom connector, the `/mcp` URL, **No sign-in**. Desktop picks it up from the same account.
- **ChatGPT:** Settings → Plugins → developer mode on → Create, the `/mcp` URL, **No authentication**, then `@learn-mcp-step-01` in a chat.

Screenshots: `claude.png`, `chatgpt.png`, and `chatgpt-server-log.png` (Cloudflare logs showing the `POST /mcp` requests at the same time as the ChatGPT calls).

## Versions (pinned)

`agents` 0.34.1, `@modelcontextprotocol/server` 2.4.0 (the exact version this `agents` release requires), `zod` 4.6.7, `wrangler` 4.169.0, TypeScript 7.0.2, Vitest 5.1.2, `@cloudflare/vitest-plugin` 1.10.0 (the renamed `@cloudflare/vitest-pool-workers`). `compatibility_date` is 2026-11-28 with no `nodejs_compat` flag.
