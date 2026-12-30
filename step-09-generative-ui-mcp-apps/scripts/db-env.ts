/**
 * Shared by the Node scripts (migrate, seed): reads DATABASE_URL from a
 * git-ignored env file, so the connection string is never typed on the
 * command line (where it would land in shell history) or committed.
 */
import { basename } from "node:path";

export function loadDatabaseUrl(envFile: string, variable = "DATABASE_URL"): string {
  process.loadEnvFile(envFile);
  const url = process.env[variable];
  if (!url || url.includes("ep-example-123456")) {
    throw new Error(`No real ${variable} in ${envFile}. Paste your Neon branch's connection string there (see .dev.vars.example).`);
  }
  return url;
}

/** Host and database name only, never the password, so you can see WHICH branch you are about to change. */
export function describeTarget(url: string, envFile: string): string {
  const { host, pathname } = new URL(url);
  return `${host}${pathname} (from ${basename(envFile)})`;
}
