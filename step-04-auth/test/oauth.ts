import { exports } from "cloudflare:workers";
import { expect } from "vitest";

/**
 * Connects a test user the way Claude or ChatGPT does, through the real
 * Worker: register a client (DCR), start the OAuth flow, sign up or in on our
 * HTML pages, choose a company, allow access, and swap the code for tokens
 * with PKCE. Nothing is faked, so these tests exercise the whole sign-in.
 */

export const ORIGIN = "http://localhost";
export const RESOURCE = `${ORIGIN}/mcp`;
// The MCP Inspector's callback. Loopback redirects are allowed because the
// test server itself runs on localhost.
export const REDIRECT_URI = "http://localhost:6274/oauth/callback";
export const SCOPE = "openid profile email offline_access notes";

export interface TestUser {
  name: string;
  email: string;
  password: string;
}

export interface Connection {
  accessToken: string;
  refreshToken: string;
  clientId: string;
  /** The verified token's claims: sub (user id), org_id, scope, exp... */
  claims: Record<string, unknown>;
  /** The consent page's Content-Security-Policy, seen during the flow. */
  consentCsp: string | null;
}

let userCount = 0;

/** A new user with a unique email, so test files never collide. */
export function newUser(label: string): TestUser {
  userCount++;
  return {
    name: `${label} ${userCount}`,
    email: `${label.toLowerCase()}-${userCount}-${crypto.randomUUID().slice(0, 8)}@example.com`,
    password: "correct horse battery staple",
  };
}

/** Calls the Worker directly, as a browser or an AI app would over HTTP. */
export function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // exports.default.fetch doesn't add Host the way a real client does, and
  // the MCP handler's DNS-rebinding guard refuses a request without it.
  headers.set("host", "localhost");
  return exports.default.fetch(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" });
}

/** A tiny cookie jar: name=value pairs from each Set-Cookie. */
class Cookies {
  private jar = new Map<string, string>();
  take(response: Response): void {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const eq = pair!.indexOf("=");
      this.jar.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    }
  }
  header(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...array)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Registers a public client with Dynamic Client Registration. */
export async function registerClient(redirectUris: string[] = [REDIRECT_URI]): Promise<Response> {
  return call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Vitest client",
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: SCOPE,
    }),
  });
}

/** Posts one of our HTML forms the way a browser does (with Origin). */
function postForm(path: string, fields: Record<string, string>, cookies: Cookies): Promise<Response> {
  return call(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN, cookie: cookies.header() },
    body: new URLSearchParams(fields).toString(),
  });
}

function locationOf(response: Response): URL {
  expect(response.status, `expected a redirect, got ${response.status}`).toBe(302);
  return new URL(response.headers.get("location")!, ORIGIN);
}

/**
 * Runs the whole sign-in and returns the tokens. `chooseCompany` picks the
 * company on the select-company page when the user belongs to several.
 */
export async function connect(
  user: TestUser,
  options: { signUp?: boolean; chooseCompany?: string } = {},
): Promise<Connection> {
  const registered = await registerClient();
  expect(registered.status, await registered.clone().text()).toBe(201); // Created
  const clientId = ((await registered.json()) as { client_id: string }).client_id;

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const cookies = new Cookies();

  const authorize = await call(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: SCOPE,
      state: "test-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    })}`,
  );
  let next = locationOf(authorize);
  expect(next.pathname).toBe("/login");

  // Sign up (the first time) or sign in on our login page.
  const signUp = options.signUp ?? true;
  const login = await postForm(
    "/login",
    {
      mode: signUp ? "sign-up" : "sign-in",
      name: user.name,
      email: user.email,
      password: user.password,
      oauth_query: next.search.slice(1),
    },
    cookies,
  );
  cookies.take(login);
  next = locationOf(login);

  if (next.pathname === "/select-company") {
    const page = await call(`${next.pathname}${next.search}`, { headers: { cookie: cookies.header() } });
    const html = await page.text();
    const ids = [...html.matchAll(/name="organizationId" value="([^"]+)"/g)].map((m) => m[1]!);
    const organizationId = options.chooseCompany ?? ids[0]!;
    expect(ids).toContain(organizationId);
    const chosen = await postForm("/select-company", { organizationId, oauth_query: next.search.slice(1) }, cookies);
    cookies.take(chosen);
    next = locationOf(chosen);
  }

  let consentCsp: string | null = null;
  if (next.pathname === "/consent") {
    const page = await call(`${next.pathname}${next.search}`, { headers: { cookie: cookies.header() } });
    expect(page.status).toBe(200);
    consentCsp = page.headers.get("content-security-policy");
    const allowed = await postForm("/consent", { accept: "true", oauth_query: next.search.slice(1) }, cookies);
    cookies.take(allowed);
    next = locationOf(allowed);
  }

  // Back at the AI app's redirect URI with a code.
  expect(`${next.origin}${next.pathname}`).toBe(REDIRECT_URI);
  expect(next.searchParams.get("state")).toBe("test-state");
  const code = next.searchParams.get("code");
  expect(code, `no code in ${next}`).toBeTruthy();

  const token = await tokenRequest({
    grant_type: "authorization_code",
    code: code!,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  expect(token.status, JSON.stringify(token.body)).toBe(200);
  const accessToken = token.body.access_token as string;
  return {
    accessToken,
    refreshToken: token.body.refresh_token as string,
    clientId,
    claims: decodeJwt(accessToken),
    consentCsp,
  };
}

/** POSTs to the token endpoint and returns the status and JSON body. */
export async function tokenRequest(fields: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Uses a refresh token once, as a client does when its access token expires. */
export function refresh(connection: Pick<Connection, "clientId">, refreshToken: string) {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: connection.clientId, resource: RESOURCE });
}

/** Reads a JWT's payload. For tests only: it does NOT check the signature. */
export function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload)) as Record<string, unknown>;
}
