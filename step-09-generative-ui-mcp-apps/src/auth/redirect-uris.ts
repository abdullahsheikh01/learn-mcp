import { isLoopbackHost } from "@better-auth/core/utils/host";

/**
 * Which redirect URIs a client may use. The redirect URI is where the
 * authorization code is sent after sign-in, so an attacker who could register
 * their own would receive a code for the user's account. We accept only:
 *
 * - the exact URIs in ALLOWED_REDIRECT_URIS (the AI apps we support, such as
 *   Claude's https://claude.ai/api/mcp/auth_callback), and
 * - http://localhost, http://127.0.0.1 or http://[::1] on any port, but ONLY while the server
 *   itself runs on localhost, so the MCP Inspector can sign in during local
 *   testing. A deployed server never accepts a loopback redirect.
 *
 * The same rule is applied twice: when a client registers (DCR) and on every
 * authorization request (for CIMD clients too), so a client can't sneak a
 * URI in through either door.
 */
export function parseAllowedRedirectUris(value: string): string[] {
  return value
    .split(",")
    .map((uri) => uri.trim())
    .filter((uri) => uri.length > 0);
}

export function isAllowedRedirectUri(uri: string, allowed: readonly string[], serverIsLocal: boolean): boolean {
  if (allowed.includes(uri)) return true; // exact match, never a prefix
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  // The MCP Inspector's callback is http://localhost:6274/oauth/callback, so
  // the name "localhost" is accepted too. Safe only because this branch is
  // reached solely on a server that is itself running on this machine.
  return serverIsLocal && url.protocol === "http:" && isLoopbackHost(url.hostname);
}
