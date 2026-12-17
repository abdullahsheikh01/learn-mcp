/**
 * The migration runner: applies db/migrations/NNNN_name.sql to a Neon branch,
 * in order, once each, and records which ones ran.
 *
 *   npm run db:migrate                                # DATABASE_URL from .dev.vars (your dev branch)
 *   npm run db:migrate -- --env-file .dev.vars.step-05  # another git-ignored file, e.g. the step-05 branch
 *
 * Runs in Node, never in the Worker: the Worker only reads data, while this
 * script changes the schema with the branch owner's connection string.
 *
 * The rules, and why:
 * - Files are named 0001_name.sql, 0002_name.sql, ... and run in that order,
 *   so every branch (dev, step-05, later steps, the test database) ends up
 *   with exactly the same schema.
 * - Each file runs in its own transaction with its schema_migrations row, so
 *   a file either applies completely and is recorded, or not at all.
 *   (So a file can't use statements Postgres refuses inside a transaction,
 *   such as CREATE INDEX CONCURRENTLY.)
 * - A transaction-level advisory lock means two runs at once can't both apply
 *   the same file. It is released at COMMIT, so it also works through Neon's
 *   connection pooler.
 * - A migration that already ran is never edited: its checksum is recorded,
 *   and the runner refuses to go on if the file changed. Fix a mistake with a
 *   NEW migration instead.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
// pg is a CommonJS package: in Node, take Client from the default export.
import pg from "pg";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");
const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;
// Any fixed number works; it only has to be the same for every run.
const LOCK_KEY = 505;

export interface MigrationFile {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

/** Reads and checks the migration files, sorted by number. */
export async function readMigrations(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    const match = FILE_PATTERN.exec(name);
    if (!match) throw new Error(`${name}: migration files must be named like 0001_create_customers.sql`);
    const version = Number(match[1]);
    if (files.some((f) => f.version === version)) throw new Error(`${name}: two migrations share number ${match[1]}`);
    const sql = await readFile(join(dir, name), "utf8");
    files.push({ version, name, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  return files;
}

/** Applies every migration that hasn't run yet. Returns the names it applied. */
export async function migrate(connectionString: string, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = await readMigrations(dir);
  const client = new pg.Client({ connectionString });
  client.on("error", (err) => console.error(`database connection error: ${err.message}`));
  await client.connect();
  try {
    // The runner's own table: one row per migration that ran.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    integer     PRIMARY KEY,
        name       text        NOT NULL UNIQUE,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    // Stop before changing anything if history and files disagree.
    const applied = await client.query<{ version: number; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    );
    for (const row of applied.rows) {
      const file = files.find((f) => f.version === row.version);
      if (!file) throw new Error(`${row.name} ran on this database but is missing from db/migrations/`);
      if (file.checksum !== row.checksum) {
        throw new Error(`${file.name} was edited after it ran. Put the change in a new migration instead.`);
      }
    }

    const ran: string[] = [];
    for (const file of files) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
        // Checked again under the lock, in case another run applied it meanwhile.
        const done = await client.query("SELECT 1 FROM schema_migrations WHERE version = $1", [file.version]);
        if (done.rowCount === 0) {
          await client.query(file.sql);
          await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
            file.version,
            file.name,
            file.checksum,
          ]);
          ran.push(file.name);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`${file.name} failed and was rolled back: ${message}`);
      }
    }
    return ran;
  } finally {
    await client.end();
  }
}

// Run from the command line (npm run db:migrate), not when imported by the tests.
if (import.meta.main) {
  const { values } = parseArgs({ options: { "env-file": { type: "string", default: ".dev.vars" } } });
  const envFile = values["env-file"];
  process.loadEnvFile(envFile);
  const url = process.env.DATABASE_URL;
  if (!url || url.includes("ep-example-123456")) {
    console.error(`No real DATABASE_URL in ${envFile}. Paste your Neon branch's connection string there (see .dev.vars.example).`);
    process.exit(1);
  }
  // Show WHICH database, so you notice before migrating the wrong branch.
  // Host and database name only: never the password.
  const { host, pathname } = new URL(url);
  console.log(`Migrating ${host}${pathname} (from ${basename(envFile)})`);
  try {
    const ran = await migrate(url);
    console.log(ran.length ? `Applied:\n${ran.map((n) => `  ${n}`).join("\n")}` : "Nothing to apply: up to date.");
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
