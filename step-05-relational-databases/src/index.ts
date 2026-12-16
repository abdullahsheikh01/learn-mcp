import { requireMcpAuth } from "@better-auth/mcp";
import { type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { type Auth, createAuth, NOTES_SCOPE } from "./auth/auth";
import { type CallerContext, listCompanyMembers, resolveIdentity } from "./auth/identity";
import { handlePage } from "./auth/pages";
import { parseAllowedRedirectUris } from "./auth/redirect-uris";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerTools } from "./tools";

// Server instructions: what this server is for, which clients may show the
// model. They describe the server; they don't tell the model how to behave.
const INSTRUCTIONS =
  "Stockroom's account notes: each signed-in user's own notes on customer accounts (calls, meetings, emails and follow-ups), kept separately for each company they belong to. " +
  "Notes saved here can be listed, read and deleted by the notes tools; they are separate from any memory the AI client keeps. " +
  "Each note is also a note:// resource that can be attached to a conversation, and the summarize_notes prompt asks for a weekly summary. " +
  "Company admins can also list the people in their company.";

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
 * `ctx.authInfo.extra.caller` is the identity /mcp verified for this request
 * (see below): the tools only ever see the caller's own notes.
 */
function createServer(ctx: McpRequestContext): McpServer {
  const caller = ctx.authInfo?.extra?.caller as CallerContext | undefined;
  // Never happens: /mcp only reaches the handler after the token is checked.
  // Failing loudly beats serving a server with nobody's notes in it.
  if (!caller) throw new Error("MCP request reached the server without a verified caller");

  // One line per request, to see in the Worker's logs (dashboard, Observability) which protocol era each
  // AI app really uses: "modern" (2026-07-28, no handshake) or "legacy"
  // (2025-era, starts with initialize). Deliberately no user, company, token
  // or arguments: only the era and the method name.
  console.log(JSON.stringify({ event: "mcp_request", era: ctx.era, method: ctx.authInfo?.extra?.method ?? "unknown" }));

  const server = new McpServer(
    { name: "learn-mcp-step-05", version: "0.1.0" },
    {
      instructions: INSTRUCTIONS,
      // Every list and read depends on who is calling, so no shared cache may
      // keep a copy: one user's notes must never be served to another.
      // (The SDK's default is the same; this makes the rule visible.)
      cacheHints: {
        "tools/list": { ttlMs: 0, cacheScope: "private" },
        "resources/list": { ttlMs: 0, cacheScope: "private" },
        "resources/templates/list": { ttlMs: 0, cacheScope: "private" },
        "resources/read": { ttlMs: 0, cacheScope: "private" },
        "prompts/list": { ttlMs: 0, cacheScope: "private" },
      },
    },
  );
  // The notes this request may touch: the caller's own, in the company they
  // chose when they connected. Both IDs come from the verified token.
  const notes = { kv: env.NOTES, owner: { orgId: caller.identity.orgId, userId: caller.identity.userId } };
  registerTools(server, notes, onNotesChanged, caller);
  registerNoteResources(server, notes);
  registerSummarizeNotes(server);
  return server;
}

// The one path clients connect to.
const MCP_PATH = "/mcp";

// Created once when the Worker starts. It holds no request data, only the
// factory above. (Better Auth is the opposite: see createAuth.)
const handler = createMcpHandler(createServer, { route: MCP_PATH });

/** Better Auth for this request, from the Worker's bindings. */
function authFor(env: Env): Auth {
  return createAuth({
    database: env.AUTH_DB,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    allowedRedirectUris: parseAllowedRedirectUris(env.ALLOWED_REDIRECT_URIS),
  });
}

/**
 * /mcp, behind sign-in. requireMcpAuth checks the bearer token (signature,
 * issuer, audience = this server's /mcp, expiry and the `notes` scope) and
 * answers 401 with discovery info when it is missing or bad, which is what
 * starts the sign-in in Claude and ChatGPT.
 */
function protectedMcp(auth: Auth, env: Env, request: Request): Promise<Response> {
  const resource = `${env.BETTER_AUTH_URL}${MCP_PATH}`;
  return requireMcpAuth(
    auth,
    async (req, claims) => {
      // The token is valid, but is the person STILL in that company? Checked
      // in the database on every call, so a removal takes effect at once.
      const identity = await resolveIdentity(auth, claims);
      if (!identity) return noLongerAMember(env);

      const caller: CallerContext = {
        identity,
        listCompanyMembers: () => listCompanyMembers(auth, identity.orgId),
      };
      return handler.fetch(req, {
        authInfo: {
          token: bearerToken(req),
          clientId: identity.clientId,
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
          resource: new URL(resource),
          extra: { caller, method: await mcpMethodOf(req) },
        },
      });
    },
    { resource, requiredScopes: [NOTES_SCOPE] },
  )(request);
}

/**
 * The JSON-RPC method, for the era log in createServer. Modern clients name it
 * in the Mcp-Method header; legacy ones only in the body, so read a COPY of
 * the body (the handler still needs the original). The value comes from the
 * client, so it is cut short and kept to method-like characters before it
 * reaches the logs.
 */
async function mcpMethodOf(request: Request): Promise<string> {
  let method = request.headers.get("mcp-method");
  if (!method) {
    const body = (await request.clone().json().catch(() => null)) as unknown;
    if (Array.isArray(body)) method = "batch";
    else if (body && typeof body === "object" && "method" in body && typeof body.method === "string") method = body.method;
  }
  return method && /^[\w/.-]{1,64}$/.test(method) ? method : "unknown";
}

/**
 * The token is genuine, but the person was removed from the company in it.
 * 401 invalid_token, so the AI app drops the token and signs in again (its
 * refresh will fail too: see customAccessTokenClaims in src/auth/auth.ts).
 */
function noLongerAMember(env: Env): Response {
  const metadata = `${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource${MCP_PATH}`;
  const message = "You are no longer a member of the company this connection was made for. Connect again to choose a company.";
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
    {
      status: 401,
      headers: {
        "www-authenticate": `Bearer error="invalid_token", error_description="${message}", resource_metadata="${metadata}"`,
      },
    },
  );
}

function bearerToken(request: Request): string {
  return request.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
}

// Wrapped in an object with `fetch`: Wrangler treats a function default export
// as a WorkerEntrypoint class, so the handler can't be exported directly.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Tokens are issued for BETTER_AUTH_URL. If the Worker is reached at any
    // other address, every token check would fail, so say so plainly instead.
    if (url.origin !== new URL(env.BETTER_AUTH_URL).origin) {
      return new Response(
        `This server is configured for ${env.BETTER_AUTH_URL} but was reached at ${url.origin}. ` +
          "Set BETTER_AUTH_URL in cloudflare.config.ts to the address you use.\n",
        { status: 500 },
      );
    }

    // A new Better Auth for every request (see createAuth for why).
    const auth = authFor(env);

    // Better Auth's own routes (sign-in, OAuth, JWKS) and the discovery
    // documents clients fetch from the domain root after a 401:
    // /.well-known/oauth-protected-resource/mcp and
    // /.well-known/oauth-authorization-server/api/auth.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // The sign-in, company and consent pages.
    const page = await handlePage(url.pathname, { auth, request, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET });
    if (page) return page;

    if (url.pathname === MCP_PATH) return protectedMcp(auth, env, request);

    return new Response(`The MCP endpoint is at ${MCP_PATH}\n`, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
