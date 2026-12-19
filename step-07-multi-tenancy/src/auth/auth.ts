import { cimd } from "@better-auth/cimd";
import { isLoopbackHost } from "@better-auth/core/utils/host";
import { mcp } from "@better-auth/mcp";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { findMembership, listMemberships } from "./membership";
import { isAllowedRedirectUri } from "./redirect-uris";

/**
 * Better Auth for this server: the sign-in, the companies (tenants) and the
 * OAuth authorization server that Claude and ChatGPT connect through.
 *
 * Build it with createAuth() INSIDE each request, never once at the top of the
 * module. A Better Auth instance holds promises and database handles tied to
 * the request that created it; on Workers, reusing them in a later request can
 * leave that request hanging. Building it costs a little CPU per request, and
 * keeps every request independent, the same rule as the MCP server factory.
 */

/**
 * Every scope this server issues. The first four are standard OAuth/OIDC:
 * who you are (openid, profile, email) and offline_access for a refresh
 * token. `sales` is ours: every MCP tool requires it. It replaced step 4's
 * `notes` scope when the notes became sales data. What an ADMIN may do is
 * decided by their role in the company, not by a scope (see src/auth/identity.ts).
 */
export const SCOPES = ["openid", "profile", "email", "offline_access", "sales"];
export const SALES_SCOPE = "sales";

/**
 * The access-token claim that carries the company the user chose when they
 * connected. Not one of the names RFC 9068 reserves (iss, sub, aud...).
 */
export const ORG_CLAIM = "org_id";

/** Access tokens live 10 minutes: a short window if one ever leaks. */
const ACCESS_TOKEN_SECONDS = 10 * 60;

/** The pages Better Auth sends people to during sign-in (src/auth/pages.ts). */
export const PAGES = { login: "/login", selectCompany: "/select-company", consent: "/consent", acceptInvitation: "/accept-invitation" } as const;

export interface AuthConfig {
  /** The D1 binding at run time; an in-memory SQLite database for the CLI. */
  database: BetterAuthOptions["database"];
  /** The server's public origin, e.g. https://learn-mcp-step-07.you.workers.dev */
  baseURL: string;
  /** Signs session cookies and the OAuth query. A Wrangler secret. */
  secret: string;
  /** Exact redirect URIs clients may use (see src/auth/redirect-uris.ts). */
  allowedRedirectUris: readonly string[];
}

export function createAuth(config: AuthConfig) {
  const { baseURL } = config;
  // The MCP endpoint is the "resource": every access token is issued for
  // exactly this URL (its audience), and a token for anything else is refused.
  const resource = `${baseURL}/mcp`;
  // Loopback redirects (the MCP Inspector) are allowed only on a local server.
  const serverIsLocal = isLoopbackHost(new URL(baseURL).hostname);
  const redirectAllowed = (uri: string) => isAllowedRedirectUri(uri, config.allowedRedirectUris, serverIsLocal);

  const auth = betterAuth({
    baseURL,
    // Better Auth's own routes live under /api/auth (its default basePath).
    secret: config.secret,
    database: config.database,

    // People sign in with an email and password. No email is sent in this
    // step, so addresses are not verified; see NOTES.md for what that means.
    emailAndPassword: { enabled: true },

    // The jwt plugin's /token endpoint hands a browser session a JWT. MCP
    // clients get their tokens from /oauth2/token instead, so turn it off.
    disabledPaths: ["/token"],

    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company. A first sign-up creates a
          // personal one, with the new user as its admin.
          after: async (user) => {
            await auth.api.createOrganization({
              body: { name: `${user.name}'s company`, slug: `personal-${user.id.toLowerCase()}`, userId: user.id },
            });
          },
        },
      },
      session: {
        create: {
          // Start each sign-in with a company already active (the first one
          // the user belongs to), so a one-company user never sees the picker.
          before: async (session) => {
            const [first] = await listMemberships(auth, session.userId);
            return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
          },
        },
      },
    },

    hooks: {
      // Dynamic Client Registration is open (a client registers before anyone
      // has signed in), so check every redirect URI it asks for here, and
      // refuse the registration if any is not on our list.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/oauth2/register") return;
        const body = ctx.body as { redirect_uris?: unknown } | undefined;
        const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
        const refused = uris.filter((uri) => typeof uri !== "string" || !redirectAllowed(uri));
        if (uris.length === 0 || refused.length > 0) {
          throw new APIError("BAD_REQUEST", {
            error: "invalid_redirect_uri",
            error_description: "This server only accepts the redirect URIs of the AI apps it supports.",
          });
        }
      }),
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys (JWKS), so
      // /mcp can check a token without a database call.
      jwt(),

      // Companies, members and roles. The creator of a company is its admin;
      // people added later are members.
      organization({ creatorRole: "admin" }),

      // The OAuth 2.1 authorization server for MCP clients. It also serves the
      // protected-resource metadata clients read after a 401.
      mcp({
        resource,
        loginPage: PAGES.login,
        consentPage: PAGES.consent,
        scopes: SCOPES,

        // Short-lived access tokens; the client uses its refresh token for a
        // new one. Each refresh token works ONCE: using it returns a new one,
        // and 0 turns off the plugin's 30-second grace period, so a stolen
        // refresh token that was already used is worthless. The cost: if a
        // refresh response is lost in transit, the user signs in again.
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
        refreshTokenReuseInterval: 0,

        // DCR, the fallback for clients without CIMD. Open, because clients
        // register before sign-in, but fenced in: registered clients may ask
        // only for our scopes, must use PKCE, and may only use allowed
        // redirect URIs (checked at registration above, and below on every
        // authorization request, which also covers CIMD clients).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: SCOPES,
        clientRegistrationRequirePKCE: true,
        validateRedirectUri: (uri, _registered, defaultResult) => defaultResult && redirectAllowed(uri),
        // Better Auth accepts plain-http redirects only to loopback IPs. The
        // MCP Inspector uses http://localhost:6274/..., so allow the name
        // "localhost" too, but only while this server itself runs locally.
        allowInsecureRedirectUri: (url) => serverIsLocal && isLoopbackHost(url.hostname),

        // After sign-in and before consent: make sure the user has chosen ONE
        // company to connect with. That choice is stored with the consent and
        // put in every token for this connection.
        postLogin: {
          page: PAGES.selectCompany,
          shouldRedirect: async ({ session, isContinuation }) => {
            const memberships = await listMemberships(auth, session.userId);
            const active = activeOrgOf(session);
            // No valid company chosen yet: ask.
            if (!active || !memberships.some((m) => m.organizationId === active)) return true;
            // More than one company: ask once per connection, so the user
            // decides which company this AI app works for.
            return !isContinuation && memberships.length > 1;
          },
          consentReferenceId: async ({ session }) => {
            const active = activeOrgOf(session);
            if (!active || !(await findMembership(auth, session.userId, active))) {
              throw new APIError("BAD_REQUEST", {
                error: "access_denied",
                error_description: "Choose a company you belong to before connecting.",
              });
            }
            return active;
          },
        },

        // Runs every time a token is issued, INCLUDING each refresh. Checking
        // membership here means a person removed from the company fails their
        // next refresh, so their access ends within one access-token lifetime
        // even if they never call /mcp. (Each /mcp call also re-checks.)
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await findMembership(auth, user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "You are no longer a member of this company. Connect again to choose a company.",
            });
          }
          return { [ORG_CLAIM]: referenceId };
        },
      }),

      // Client ID Metadata Documents, the 2026-07-28 spec's preferred way for
      // a client to identify itself: its client_id is an https URL to its own
      // description. The fetch is fenced against SSRF (src/auth/cimd-fetch.ts).
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

/** The organization plugin adds activeOrganizationId to the session. */
function activeOrgOf(session: Record<string, unknown>): string | undefined {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
