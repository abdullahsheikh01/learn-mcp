/**
 * Applies the numbered migrations to EVERY tenant database: the shared one and
 * each dedicated one, so no database falls behind (book lesson 19.6).
 *
 *   npm run db:migrate:all                                  # reads .dev.vars
 *   npm run db:migrate:all -- --env-file .dev.vars.step-07  # another git-ignored file
 *
 * The env file holds one connection string (the database OWNER's) per database:
 *   DATABASE_URL=...              the shared database
 *   DATABASE_URL_DEDICATED_1=...  the enterprise company's own database
 * Any variable that starts with DATABASE_URL is migrated, so a new dedicated
 * database is one more line. Each run uses the same runner as npm run db:migrate
 * (checksums, one transaction per file, advisory lock).
 *
 * A database that fails does not stop the others, but the script exits with an
 * error so CI fails and nobody mistakes a half-migrated fleet for a finished one.
 */
import { parseArgs } from "node:util";
import { migrate } from "./migrate.ts";
import { describeTarget } from "./db-env.ts";

/** Every database connection string in an env file, shared first. */
export function tenantDatabaseUrls(envFile: string): { name: string; url: string }[] {
  process.loadEnvFile(envFile);
  const found = Object.entries(process.env)
    .filter(([name, value]) => /^DATABASE_URL(_[A-Z0-9_]+)?$/.test(name) && value && !value.includes("ep-example-123456"))
    .map(([name, url]) => ({ name, url: url as string }));
  if (!found.some((d) => d.name === "DATABASE_URL")) throw new Error(`No real DATABASE_URL in ${envFile}. Paste your Neon branch's connection string there.`);
  return found.sort((a, b) => (a.name === "DATABASE_URL" ? -1 : b.name === "DATABASE_URL" ? 1 : a.name.localeCompare(b.name)));
}

/** Migrates each database in turn. Returns what happened to each, never throws for one database's failure. */
export async function migrateAll(databases: { name: string; url: string }[]): Promise<{ name: string; ran: string[]; error?: string }[]> {
  const results: { name: string; ran: string[]; error?: string }[] = [];
  for (const { name, url } of databases) {
    try {
      results.push({ name, ran: await migrate(url) });
    } catch (err) {
      results.push({ name, ran: [], error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "env-file": { type: "string", default: ".dev.vars" } } });
  const envFile = values["env-file"];
  try {
    const databases = tenantDatabaseUrls(envFile);
    for (const d of databases) console.log(`${d.name}: ${describeTarget(d.url, envFile)}`);
    const results = await migrateAll(databases);
    for (const r of results) {
      console.log(r.error ? `${r.name}: FAILED: ${r.error}` : `${r.name}: ${r.ran.length ? `applied ${r.ran.join(", ")}` : "up to date"}`);
    }
    if (results.some((r) => r.error)) process.exit(1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
