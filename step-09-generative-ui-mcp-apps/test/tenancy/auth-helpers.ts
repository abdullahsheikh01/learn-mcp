import { env } from "cloudflare:workers";
import { createAuth } from "../../src/auth/auth";

/** Better Auth for direct, server-side setup steps (adding a member, as an admin's accepted invitation would). */
export function testAuth() {
  return createAuth({ database: env.AUTH_DB, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET, allowedRedirectUris: [] });
}
