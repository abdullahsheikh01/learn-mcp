import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth/auth";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch";
import type { Note, NotePage } from "../src/notes/store";
import { callTool, warmUp } from "./mcp";
import {
  type Connection,
  call,
  connect,
  decodeJwt,
  newUser,
  ORIGIN,
  REDIRECT_URI,
  RESOURCE,
  refresh,
  registerClient,
} from "./oauth";

/** Better Auth for direct, server-side setup steps (adding members, signing test tokens). */
function testAuth() {
  return createAuth({
    database: env.AUTH_DB,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    allowedRedirectUris: [],
  });
}

/** Sends tools/list with a given Authorization header (or none) and returns the raw response. */
function rawMcpCall(authorization?: string): Promise<Response> {
  return call("/mcp", {
    method: "POST",
    headers: {
      ...(authorization ? { authorization } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

/** Adds an existing user to a company with a role, as an admin's invite would. */
async function addMember(userId: string, organizationId: string, role: "admin" | "member") {
  await testAuth().api.addMember({ body: { userId, organizationId, role } });
}

async function setRole(userId: string, organizationId: string, role: "admin" | "member") {
  await env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, userId, organizationId).run();
}

async function removeMember(userId: string, organizationId: string) {
  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(userId, organizationId).run();
}

describe("discovery and the 401 that starts sign-in", () => {
  beforeAll(warmUp, 120_000);

  it("answers /mcp without a token with 401 and the protected-resource metadata URL", async () => {
    const response = await rawMcpCall();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("serves protected-resource metadata naming /mcp and its authorization server", async () => {
    const response = await call("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { resource: string; authorization_servers: string[]; scopes_supported?: string[] };
    expect(metadata.resource).toBe(RESOURCE);
    expect(metadata.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);
    expect(metadata.scopes_supported).toContain("notes");
  });

  it("serves authorization-server metadata that prefers CIMD and keeps DCR as the fallback", async () => {
    // RFC 8414: an issuer with a path (/api/auth) has its metadata at
    // /.well-known/oauth-authorization-server/api/auth.
    const response = await call("/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.registration_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
  });
});

/**
 * A 2025-era initialize: the old handshake. No Mcp-Method or
 * Mcp-Protocol-Version header, and the version is in the body instead.
 */
function legacyInitialize(authorization?: string): Promise<Response> {
  return call("/mcp", {
    method: "POST",
    headers: {
      ...(authorization ? { authorization } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "legacy-client", version: "1.0.0" } },
    }),
  });
}

/** Signs a token with this server's own keys, for the audience given. */
function signTestToken(user: Connection, aud: string) {
  return testAuth().api.signJWT({
    body: {
      payload: {
        sub: user.claims.sub as string,
        azp: user.clientId,
        scope: "openid notes",
        org_id: user.claims.org_id as string,
        iss: `${ORIGIN}/api/auth`,
        aud,
      },
    },
  });
}

/** The era log lines createServer wrote while `run` ran. */
async function eraLogs(run: () => Promise<unknown>): Promise<{ lines: Record<string, unknown>[]; raw: string }> {
  const spy = vi.spyOn(console, "log");
  try {
    await run();
    const raw = spy.mock.calls.map((args) => args.join(" ")).join("\n");
    const lines = spy.mock.calls
      .map((args) => {
        try {
          return JSON.parse(String(args[0])) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((line): line is Record<string, unknown> => line?.event === "mcp_request");
    return { lines, raw };
  } finally {
    spy.mockRestore();
  }
}

describe("the legacy (2025-era) path is behind sign-in too", () => {
  let user: Connection;
  beforeAll(async () => {
    await warmUp();
    user = await connect(newUser("Legacy"));
  }, 120_000);

  it("answers a legacy initialize without a token with 401 and the discovery info", async () => {
    const response = await legacyInitialize();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("refuses a legacy initialize with a valid token for another audience", async () => {
    const wrong = await signTestToken(user, "https://some-other-service.example/mcp");
    const response = await legacyInitialize(`Bearer ${wrong.token}`);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("serves a legacy initialize with a good token, and logs it as the legacy era", async () => {
    const { lines, raw } = await eraLogs(async () => {
      const response = await legacyInitialize(`Bearer ${user.accessToken}`);
      expect(response.status).toBe(200);
    });
    expect(lines).toContainEqual({ event: "mcp_request", era: "legacy", method: "initialize" });
    // The log line holds no token and no user data.
    expect(raw).not.toContain(user.accessToken);
    expect(raw).not.toContain(user.claims.sub as string);
    expect(raw).not.toContain(user.claims.org_id as string);
  });

  it("logs a 2026-07-28 request as the modern era", async () => {
    const { lines } = await eraLogs(async () => {
      expect((await rawMcpCall(`Bearer ${user.accessToken}`)).status).toBe(200);
    });
    expect(lines).toContainEqual({ event: "mcp_request", era: "modern", method: "tools/list" });
  });
});

describe("tokens", () => {
  let user: Connection;
  beforeAll(async () => {
    await warmUp();
    user = await connect(newUser("Tokens"));
  }, 120_000);

  it("issues access tokens for /mcp that last 10 minutes and carry the company", async () => {
    // With the openid scope, the audience is /mcp plus Better Auth's own
    // userinfo endpoint; /mcp checks that its own URL is in the list.
    expect(user.claims.aud).toContain(RESOURCE);
    expect((user.claims.exp as number) - (user.claims.iat as number)).toBe(600);
    expect(typeof user.claims.org_id).toBe("string");
    expect(user.claims.scope).toContain("notes");
  });

  it("puts the AI app's origin in the consent page's form-action, so Allow can redirect back", async () => {
    expect(user.consentCsp).toContain(`form-action 'self' ${new URL(REDIRECT_URI).origin}`);
    expect(user.consentCsp).toContain("frame-ancestors 'none'");
  });

  it("refuses a token signed by this server but issued for another audience", async () => {
    const sign = (aud: string) => signTestToken(user, aud);

    // Control: the same kind of token for the right audience is accepted...
    const right = await sign(RESOURCE);
    expect((await rawMcpCall(`Bearer ${right.token}`)).status).toBe(200);

    // ...so the audience alone is what makes this one fail.
    const wrong = await sign("https://some-other-service.example/mcp");
    const response = await rawMcpCall(`Bearer ${wrong.token}`);
    expect(response.status).toBe(401);
  });

  it("refuses a token whose payload was changed (bad signature)", async () => {
    const [header, , signature] = user.accessToken.split(".");
    const payload = btoa(JSON.stringify({ ...user.claims, org_id: "someone-elses-company" })).replace(/=+$/, "");
    const response = await rawMcpCall(`Bearer ${header}.${payload}.${signature}`);
    expect(response.status).toBe(401);
  });

  it("replaces the refresh token on every use, and refuses a used one", async () => {
    const first = await refresh(user, user.refreshToken);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const newRefreshToken = first.body.refresh_token as string;
    expect(newRefreshToken).not.toBe(user.refreshToken);
    expect(decodeJwt(first.body.access_token as string).org_id).toBe(user.claims.org_id);

    // No grace period: the old refresh token is dead at once.
    const replay = await refresh(user, user.refreshToken);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
  });
});

describe("tenant isolation: each user sees only their own notes", () => {
  let alice: Connection;
  let bob: Connection;
  beforeAll(async () => {
    await warmUp();
    alice = await connect(newUser("Alice"));
    bob = await connect(newUser("Bob"));
  }, 120_000);

  it("gives each new user their own personal company", () => {
    expect(alice.claims.org_id).not.toBe(bob.claims.org_id);
  });

  it("doesn't let one user read, list or delete another user's note", async () => {
    const created = await callTool<Note>(
      "create_note",
      { title: "Alice's secret", account: "Karachi Foods", kind: "call", body: "Only Alice may read this." },
      alice.accessToken,
    );
    const id = created.result!.structuredContent!.id;

    const read = await callTool("get_note", { id }, bob.accessToken);
    expect(read.result?.isError).toBe(true);
    expect(read.result?.content[0]?.text).toContain("No note has the id");

    const listed = await callTool<NotePage>("list_notes", { limit: 50 }, bob.accessToken);
    expect(listed.result?.structuredContent?.notes.some((n) => n.id === id)).toBe(false);

    const deleted = await callTool("delete_note", { id }, bob.accessToken);
    expect(deleted.result?.isError).toBe(true);

    // Control: Alice still has it.
    const own = await callTool<Note>("get_note", { id }, alice.accessToken);
    expect(own.result?.structuredContent?.body).toBe("Only Alice may read this.");
  });

  it("keeps a user's notes in one company apart from their notes in another", async () => {
    // Bob joins Alice's company and connects a second time, choosing it.
    const bobUser = newUser("Bob2");
    const bobPersonal = await connect(bobUser);
    await addMember(bobPersonal.claims.sub as string, alice.claims.org_id as string, "member");
    const bobInAlicesCompany = await connect(bobUser, { signUp: false, chooseCompany: alice.claims.org_id as string });
    expect(bobInAlicesCompany.claims.org_id).toBe(alice.claims.org_id);

    const created = await callTool<Note>(
      "create_note",
      { title: "Personal", account: "Lahore Traders", kind: "general", body: "In Bob's own company." },
      bobPersonal.accessToken,
    );
    const id = created.result!.structuredContent!.id;
    const read = await callTool("get_note", { id }, bobInAlicesCompany.accessToken);
    expect(read.result?.isError).toBe(true);
    // Two full sign-ins: more than Vitest's 5 s default when files run in parallel.
  }, 30_000);
});

describe("roles and membership, checked on every call", () => {
  let admin: Connection;
  let memberUser: ReturnType<typeof newUser>;
  let member: Connection;
  let orgId: string;

  beforeAll(async () => {
    await warmUp();
    admin = await connect(newUser("Admin"));
    orgId = admin.claims.org_id as string;
    memberUser = newUser("Member");
    const personal = await connect(memberUser);
    await addMember(personal.claims.sub as string, orgId, "member");
    // A member of two companies is asked which one this connection is for.
    member = await connect(memberUser, { signUp: false, chooseCompany: orgId });
  }, 120_000);

  it("connects the member to the company they chose", () => {
    expect(member.claims.org_id).toBe(orgId);
  });

  it("lets an admin list the company's members", async () => {
    const response = await callTool<{ members: { email: string; role: string }[] }>("list_company_members", {}, admin.accessToken);
    expect(response.result?.isError).toBeFalsy();
    const members = response.result?.structuredContent?.members ?? [];
    expect(members).toHaveLength(2);
    expect(members.find((m) => m.email === memberUser.email)?.role).toBe("member");
  });

  it("refuses list_company_members for a member, with a 403-style error", async () => {
    const response = await callTool("list_company_members", {}, member.accessToken);
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("Forbidden (403)");
  });

  it("takes admin rights away on the next call after a demotion, with the same token", async () => {
    const second = newUser("Deputy");
    const deputyPersonal = await connect(second);
    await addMember(deputyPersonal.claims.sub as string, orgId, "admin");
    const deputy = await connect(second, { signUp: false, chooseCompany: orgId });
    expect((await callTool("list_company_members", {}, deputy.accessToken)).result?.isError).toBeFalsy();

    await setRole(deputy.claims.sub as string, orgId, "member");
    const after = await callTool("list_company_members", {}, deputy.accessToken);
    expect(after.result?.isError).toBe(true);
    // Two full sign-ins: more than Vitest's 5 s default when files run in parallel.
  }, 30_000);

  it("refuses a removed member on their next call, and their next refresh", async () => {
    // Control: the member's token works before the removal.
    expect((await rawMcpCall(`Bearer ${member.accessToken}`)).status).toBe(200);

    await removeMember(member.claims.sub as string, orgId);

    // Same, still-unexpired token: refused, because membership is re-checked.
    const response = await rawMcpCall(`Bearer ${member.accessToken}`);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("no longer a member");

    // And no new token: customAccessTokenClaims re-checks on refresh.
    const refreshed = await refresh(member, member.refreshToken);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body.error).toBe("invalid_grant");
  });
});

describe("client registration is locked down", () => {
  beforeAll(warmUp, 120_000);

  it("refuses to register a redirect URI that isn't on the allow-list", async () => {
    const response = await registerClient(["https://attacker.example/callback"]);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid_redirect_uri");
  });

  it("refuses a registration that asks for a scope this server doesn't issue", async () => {
    const response = await call("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Greedy client",
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        scope: "openid notes admin:everything",
      }),
    });
    expect(response.status).toBe(400);
  });

  // With "no-referrer", browsers send "Origin: null" on same-site form posts,
  // and the CSRF check above refused every real sign-in. The tests set Origin
  // themselves, so they couldn't see that; this checks the policy directly.
  it.each(["/login", "/select-company", "/consent"])("serves %s with referrer-policy same-origin", async (path) => {
    const response = await call(path);
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
  });

  it("refuses a cross-site post to the login form (CSRF)", async () => {
    const response = await call("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://attacker.example" },
      body: "mode=sign-in&email=a%40b.c&password=x",
    });
    expect(response.status).toBe(403);
  });
});

describe("CIMD fetch is fenced against SSRF", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["plain http", "http://client.example/metadata.json"],
    ["localhost", "https://localhost/metadata.json"],
    ["a loopback IP", "https://127.0.0.1/metadata.json"],
    ["a private IP", "https://10.0.0.5/metadata.json"],
    ["the cloud metadata address", "https://169.254.169.254/latest/meta-data"],
    ["an IPv6 loopback", "https://[::1]/metadata.json"],
  ])("refuses %s without fetching it", async (_label, url) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(fetchClientMetadataResource(url)).rejects.toThrow(/Refused to fetch client metadata/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a public name that resolves to a private address", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ Answer: [{ type: 1, data: "192.168.1.10" }] }),
    );
    await expect(fetchClientMetadataResource("https://sneaky.example/metadata.json")).rejects.toThrow(/non-public address/);
  });

  it("doesn't follow a redirect, and cuts off a document over 5 KB", async () => {
    const dns = Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] });
    let metadataResponse: Response = new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input instanceof Request ? input.url : input).startsWith("https://cloudflare-dns.com") ? dns.clone() : metadataResponse,
    );

    const redirected = await fetchClientMetadataResource("https://client.example/metadata.json");
    expect(redirected.status).toBe(302);
    const metadataCall = fetchSpy.mock.calls.find(([input]) => !String(input).startsWith("https://cloudflare-dns.com"));
    expect(metadataCall?.[1]?.redirect).toBe("manual");

    metadataResponse = new Response("x".repeat(6 * 1024)); // no content-length, so it's read as a stream
    await expect(fetchClientMetadataResource("https://client.example/metadata.json")).rejects.toThrow(/larger than/);
  });
});
