import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { acceptInvitation, describeInvitation } from "../company/service";
import { type Auth, PAGES } from "./auth";

/**
 * The three pages a person sees while connecting this server to an AI app:
 *
 *   /login           sign in, or create an account
 *   /select-company  choose which company this connection acts for
 *   /consent         allow (or deny) the AI app access
 *
 * They are plain HTML forms with no JavaScript. Each form posts back to the
 * same path; the Worker calls Better Auth's API for it and answers with a
 * redirect to the next step. Better Auth puts a SIGNED copy of the OAuth
 * request in each page's query string, and every form carries it on as the
 * hidden field `oauth_query`, so Better Auth can check nobody changed it.
 */

export interface PageContext {
  auth: Auth;
  request: Request;
  baseURL: string;
  secret: string;
}

const SCOPE_TEXT: Record<string, string> = {
  openid: "Know who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it",
  sales: "Read this company's sales data (read-only)",
};

/** Returns the page's response, or undefined if `pathname` isn't a page. */
export async function handlePage(pathname: string, ctx: PageContext): Promise<Response | undefined> {
  if (!(Object.values(PAGES) as string[]).includes(pathname)) return undefined;
  const { method } = ctx.request;
  if (method !== "GET" && method !== "POST") return new Response("Method not allowed", { status: 405 });
  // A form post must come from our own pages. Browsers always send Origin on
  // a POST, so a missing or foreign one is a cross-site request (CSRF).
  if (method === "POST" && ctx.request.headers.get("origin") !== new URL(ctx.baseURL).origin) {
    return new Response("Forbidden", { status: 403 });
  }

  switch (pathname) {
    case PAGES.login:
      return method === "GET" ? loginPage(oauthQueryFromUrl(ctx)) : submitLogin(ctx);
    case PAGES.selectCompany:
      return method === "GET" ? selectCompanyPage(ctx, oauthQueryFromUrl(ctx)) : submitSelectCompany(ctx);
    case PAGES.consent:
      return method === "GET" ? consentPage(ctx, oauthQueryFromUrl(ctx)) : submitConsent(ctx);
    case PAGES.acceptInvitation:
      return method === "GET" ? invitationPage(ctx) : submitInvitation(ctx);
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- /login

function loginPage(oauthQuery: string, error?: string): Response {
  const hidden = hiddenQuery(oauthQuery);
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom sales</h1>
     ${errorBox(error)}
     <form method="post" action="${PAGES.login}">
       <input type="hidden" name="mode" value="sign-in">${hidden}
       <label>Email <input type="email" name="email" required autocomplete="email"></label>
       <label>Password <input type="password" name="password" required autocomplete="current-password"></label>
       <button type="submit">Sign in</button>
     </form>
     <h2>New here? Create an account</h2>
     <form method="post" action="${PAGES.login}">
       <input type="hidden" name="mode" value="sign-up">${hidden}
       <label>Your name <input type="text" name="name" required maxlength="80" autocomplete="name"></label>
       <label>Email <input type="email" name="email" required autocomplete="email"></label>
       <label>Password (at least 8 characters) <input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
       <button type="submit">Create account</button>
     </form>`,
  );
}

async function submitLogin(ctx: PageContext): Promise<Response> {
  const form = await ctx.request.formData();
  const oauthQuery = field(form, "oauth_query");
  const email = field(form, "email");
  const password = field(form, "password");
  const signUp = field(form, "mode") === "sign-up";

  const result = signUp
    ? await callAuth(ctx, "POST", "/sign-up/email", { name: field(form, "name"), email, password, oauth_query: oauthQuery })
    : await callAuth(ctx, "POST", "/sign-in/email", { email, password, oauth_query: oauthQuery });

  if (!result.ok) return withCookies(loginPage(oauthQuery, result.message), result.cookies);
  // Signed in with no OAuth request in progress (someone opened /login directly).
  if (!result.url) return withCookies(page("Signed in", "<h1>You're signed in</h1><p>You can close this tab.</p>"), result.cookies);
  return redirect(result.url, result.cookies);
}

// ---------------------------------------------------------------- /select-company

async function selectCompanyPage(ctx: PageContext, oauthQuery: string, error?: string): Promise<Response> {
  const orgs = await callAuth(ctx, "GET", "/organization/list");
  if (!orgs.ok) return expiredPage();
  const list = Array.isArray(orgs.body) ? (orgs.body as { id: string; name: string }[]) : [];
  if (list.length === 0) {
    return page(
      "No company",
      "<h1>You don't belong to any company</h1><p>Ask an admin of your company to add you, then connect again from your AI app.</p>",
    );
  }
  const options = list
    .map(
      (org, i) =>
        `<label class="choice"><input type="radio" name="organizationId" value="${escapeHtml(org.id)}"${i === 0 ? " checked" : ""}> ${escapeHtml(org.name)}</label>`,
    )
    .join("");
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
     <p>The AI app will see sales data for this company only. To use another company, connect again.</p>
     ${errorBox(error)}
     <form method="post" action="${PAGES.selectCompany}">${hiddenQuery(oauthQuery)}
       ${options}
       <button type="submit">Continue</button>
     </form>`,
  );
}

async function submitSelectCompany(ctx: PageContext): Promise<Response> {
  const form = await ctx.request.formData();
  const oauthQuery = field(form, "oauth_query");
  const organizationId = field(form, "organizationId");

  // Better Auth checks the user really is a member before making it active.
  const active = await callAuth(ctx, "POST", "/organization/set-active", { organizationId });
  if (!active.ok) return selectCompanyPage(ctx, oauthQuery, active.message);
  // Back into the OAuth flow; postLogin.shouldRedirect runs again and now
  // finds a valid company, so the user goes on to the consent page.
  const next = await callAuth(ctx, "POST", "/oauth2/continue", { postLogin: true, oauth_query: oauthQuery }, active.cookies);
  if (!next.ok || !next.url) return selectCompanyPage(ctx, oauthQuery, next.message);
  return redirect(next.url, [...active.cookies, ...next.cookies]);
}

// ---------------------------------------------------------------- /consent

async function consentPage(ctx: PageContext, oauthQuery: string): Promise<Response> {
  // Check the signature BEFORE trusting anything in the query, because the
  // redirect URI below goes into the page's security policy.
  if (!(await verifyOAuthQueryParams(oauthQuery, ctx.secret))) {
    return page("Link expired", "<h1>This sign-in link has expired</h1><p>Start connecting again from your AI app.</p>");
  }
  const params = new URLSearchParams(oauthQuery);
  const clientId = params.get("client_id") ?? "";
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);

  const client = await callAuth(ctx, "GET", `/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`);
  if (!client.ok) return expiredPage();
  const clientName = (client.body as { client_name?: string } | null)?.client_name || "An AI app";
  const org = await callAuth(ctx, "GET", "/organization/get-full-organization");
  const orgName = (org.body as { name?: string } | null)?.name ?? "your company";

  const items = scopes.map((s) => `<li>${escapeHtml(SCOPE_TEXT[s] ?? s)}</li>`).join("");
  return page(
    "Allow access",
    `<h1>Allow ${escapeHtml(clientName)} to use Stockroom sales?</h1>
     <p>It will act as you, in <strong>${escapeHtml(orgName)}</strong>. It will be able to:</p>
     <ul>${items}</ul>
     <form method="post" action="${PAGES.consent}">${hiddenQuery(oauthQuery)}
       <button type="submit" name="accept" value="true">Allow</button>
       <button type="submit" name="accept" value="false" class="secondary">Deny</button>
     </form>`,
    // Clicking Allow posts this form, and our answer redirects the browser on
    // to the AI app. Chrome applies form-action to that redirect too, so
    // without the app's origin here, clicking Allow would silently do nothing.
    { formActionOrigins: redirectOrigin(params.get("redirect_uri")) },
  );
}

async function submitConsent(ctx: PageContext): Promise<Response> {
  const form = await ctx.request.formData();
  const oauthQuery = field(form, "oauth_query");
  const accept = field(form, "accept") === "true";
  const result = await callAuth(ctx, "POST", "/oauth2/consent", { accept, oauth_query: oauthQuery });
  if (!result.ok || !result.url) return page("Something went wrong", `<h1>That didn't work</h1>${errorBox(result.message)}`);
  // To the AI app's redirect URI, with a code (Allow) or an error (Deny).
  return redirect(result.url, result.cookies);
}

// ---------------------------------------------------------------- /accept-invitation

// Invitation IDs are long random strings; anything else is not a link we made.
const INVITATION_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** The signed-in person (a browser session, not an MCP token), or null. */
async function signedInUser(ctx: PageContext): Promise<{ id: string; email: string } | null> {
  const session = await ctx.auth.api.getSession({ headers: ctx.request.headers });
  return session ? { id: session.user.id, email: session.user.email } : null;
}

/**
 * The page behind an invitation link. The person must be signed in with the
 * email address that was invited; the link alone is not enough, and neither is
 * the address alone. The server sends no email, so the admin passes the link on.
 */
async function invitationPage(ctx: PageContext): Promise<Response> {
  const id = new URL(ctx.request.url).searchParams.get("id") ?? "";
  if (!INVITATION_ID.test(id)) return page("Invitation", "<h1>This isn't an invitation link</h1><p>Ask an admin of your company to invite you again.</p>");
  const found = await describeInvitation(ctx.auth, id);
  if (!found.ok) return page("Invitation", `<h1>Invitation not valid</h1><p>${escapeHtml(found.reason)}</p>`);
  const user = await signedInUser(ctx);
  if (!user) {
    return page(
      "Invitation",
      `<h1>You're invited to join ${escapeHtml(found.invitation.company)}</h1>
       <p>Sign in or create an account with <strong>${escapeHtml(found.invitation.email)}</strong> at <a href="${PAGES.login}">the sign-in page</a>, then open this link again.</p>`,
    );
  }
  return page(
    "Join a company",
    `<h1>Join ${escapeHtml(found.invitation.company)}?</h1>
     <p>You are signed in as <strong>${escapeHtml(user.email)}</strong>. You will join as ${escapeHtml(found.invitation.role)}.</p>
     <form method="post" action="${PAGES.acceptInvitation}">
       <input type="hidden" name="id" value="${escapeHtml(id)}">
       <button type="submit">Join</button>
     </form>`,
  );
}

async function submitInvitation(ctx: PageContext): Promise<Response> {
  const form = await ctx.request.formData();
  const id = field(form, "id");
  if (!INVITATION_ID.test(id)) return page("Invitation", "<h1>This isn't an invitation link</h1>");
  const user = await signedInUser(ctx);
  if (!user) return page("Sign in first", `<h1>Sign in first</h1><p><a href="${PAGES.login}">Sign in</a>, then open the invitation link again.</p>`);
  const result = await acceptInvitation(ctx.auth, user, id);
  if (!result.ok) return page("Invitation", `<h1>That didn't work</h1>${errorBox(result.reason)}`);
  return page(
    "Joined",
    `<h1>You joined ${escapeHtml(result.company)}</h1><p>Connect your AI app again and choose ${escapeHtml(result.company)} when it asks which company to use.</p>`,
  );
}

// ---------------------------------------------------------------- helpers

interface AuthResult {
  ok: boolean;
  body: unknown;
  /** Where Better Auth wants the browser to go next, if anywhere. */
  url?: string;
  /** A message safe to show the person. */
  message?: string;
  cookies: string[];
}

/**
 * Calls one Better Auth endpoint the way a browser would, carrying the
 * person's cookies and Origin, so all of Better Auth's own checks (session,
 * origin, rate limits) still apply. `extraCookies` passes on cookies an
 * earlier call in the same form post just set.
 */
async function callAuth(
  ctx: PageContext,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  extraCookies: string[] = [],
): Promise<AuthResult> {
  const headers = new Headers({ accept: "application/json" });
  const cookie = [ctx.request.headers.get("cookie"), ...extraCookies.map((c) => c.split(";")[0])].filter(Boolean).join("; ");
  if (cookie) headers.set("cookie", cookie);
  const origin = ctx.request.headers.get("origin") ?? new URL(ctx.baseURL).origin;
  headers.set("origin", origin);
  const userAgent = ctx.request.headers.get("user-agent");
  if (userAgent) headers.set("user-agent", userAgent);
  if (body) headers.set("content-type", "application/json");

  const response = await ctx.auth.handler(
    new Request(`${ctx.baseURL}/api/auth${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }),
  );
  const cookies = response.headers.getSetCookie();
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const url = typeof parsed?.url === "string" ? parsed.url : undefined;
  const message =
    typeof parsed?.message === "string"
      ? parsed.message
      : typeof parsed?.error_description === "string"
        ? parsed.error_description
        : response.ok
          ? undefined
          : "Something went wrong. Try again.";
  return { ok: response.ok, body: parsed, url, message, cookies };
}

/** The signed OAuth query Better Auth put on this page's URL. */
function oauthQueryFromUrl(ctx: PageContext): string {
  return new URL(ctx.request.url).search.slice(1);
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function hiddenQuery(oauthQuery: string): string {
  return `<input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">`;
}

function errorBox(message?: string): string {
  return message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : "";
}

function expiredPage(): Response {
  return page("Sign in again", "<h1>Your sign-in has expired</h1><p>Start connecting again from your AI app.</p>");
}

/** The redirect URI's origin, for form-action, or nothing if it isn't http(s). */
function redirectOrigin(redirectUri: string | null): string[] {
  if (!redirectUri) return [];
  try {
    const url = new URL(redirectUri);
    return url.protocol === "https:" || url.protocol === "http:" ? [url.origin] : [];
  } catch {
    return [];
  }
}

function redirect(location: string, cookies: string[]): Response {
  return withCookies(new Response(null, { status: 302, headers: { location } }), cookies);
}

function withCookies(response: Response, cookies: string[]): Response {
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * One HTML page with strict security headers:
 * - no scripts at all (default-src 'none'), inline styles only
 * - forms may post only to this server, plus the AI app on the consent page
 * - the page can't be framed, so nobody can trick a click on Allow
 * - referrer-policy same-origin: the URL holds the OAuth request, so no
 *   referrer ever goes to the AI app or any other site. It must NOT be
 *   no-referrer: with that policy browsers send "Origin: null" on every form
 *   POST, even to the same site, and the origin check in handlePage would
 *   refuse every real sign-in. same-origin keeps the real Origin on our own
 *   posts.
 */
function page(title: string, body: string, options: { formActionOrigins?: string[] } = {}): Response {
  const formAction = ["'self'", ...(options.formActionOrigins ?? [])].join(" ");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Stockroom sales</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; background: #fff; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  label { display: block; margin: .75rem 0; } input[type=email], input[type=password], input[type=text] { display: block; width: 100%; padding: .5rem; box-sizing: border-box; }
  .choice { display: flex; gap: .5rem; align-items: center; }
  button { margin: .75rem .5rem 0 0; padding: .5rem 1rem; font: inherit; cursor: pointer; }
  .secondary { background: none; }
  .error { color: #b42318; }
  @media (prefers-color-scheme: dark) { body { color: #e6edf3; background: #0d1117; } .error { color: #ff7b72; } }
</style>
</head>
<body>
${body}
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cache-control": "no-store",
    },
  });
}
