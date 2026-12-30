/**
 * FOR THE BETTER AUTH CLI ONLY. Never imported by the Worker.
 *
 * The CLI reads a Better Auth config to work out which tables and columns the
 * plugins need, then writes the SQL. It runs in Node.js, where the Worker's D1
 * binding doesn't exist, so this file builds the SAME config (the same
 * createAuth, so the same plugins and options) on an empty in-memory SQLite
 * database instead. D1 is SQLite too, so the SQL it generates runs on D1.
 *
 * Regenerate after changing plugins (see the README's migration steps):
 *   npx auth generate --config auth.cli.ts --output <migration file> --yes
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth/auth";

export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  // Placeholders: the schema doesn't depend on them.
  baseURL: "http://localhost:8787",
  secret: "cli-only-placeholder-secret-not-used-at-run-time",
  allowedRedirectUris: [],
});
