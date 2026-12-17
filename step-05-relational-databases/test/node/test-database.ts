/**
 * The test run's own Postgres database: created before the tests, migrated
 * with the same runner as every Neon branch, and dropped after.
 *
 * Why a real database and not a mock: a mock answers whatever we tell it to,
 * so it can't catch a wrong SQL statement, a missing org_id in a join, or a
 * constraint that doesn't hold. Only Postgres can.
 *
 * Where it lives: a throwaway DATABASE (not a branch) named
 * stockroom_test_<time>_<pid>, created on the server in TEST_DATABASE_ADMIN_URL,
 * or else on the branch in .dev.vars (your dev branch). Neon's free plan
 * limits branches, not databases, so this costs no branch. A local Postgres
 * works too: set TEST_DATABASE_ADMIN_URL=postgresql://postgres@localhost/postgres.
 *
 * Runs in Node (vitest.config.ts and globalSetup), never in the Worker.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

const PREFIX = "stockroom_test_";

/** The server to create the test database on, from the environment or .dev.vars. */
function adminUrl(): string {
  let url = process.env.TEST_DATABASE_ADMIN_URL;
  if (!url && existsSync(".dev.vars")) url = parseEnv(readFileSync(".dev.vars", "utf8")).DATABASE_URL;
  if (!url || url.includes("ep-example-123456")) {
    throw new Error(
      "The tests need a Postgres server to create their own database on. Put your Neon DEV branch's connection string " +
        "in .dev.vars (DATABASE_URL), or set TEST_DATABASE_ADMIN_URL to a local Postgres.",
    );
  }
  return url;
}

/**
 * This run's database name and URL. Stored in process.env so vitest.config.ts
 * and globalSetup, which run in the same Node process, agree on one name.
 */
export function testDatabase(): { name: string; url: string; admin: string } {
  const admin = adminUrl();
  process.env.TEST_DATABASE_NAME ??= `${PREFIX}${Date.now()}_${process.pid}`;
  const name = process.env.TEST_DATABASE_NAME;
  const url = new URL(admin);
  url.pathname = `/${name}`;
  return { name, url: url.toString(), admin };
}

async function withAdmin<T>(admin: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: admin });
  client.on("error", (err) => console.error(`test database admin connection error: ${err.message}`));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function createTestDatabase(name: string, admin: string): Promise<void> {
  // The name is generated above (prefix, digits, underscore), never typed by
  // anyone, so it is safe to put in the SQL; CREATE DATABASE can't take a parameter.
  if (!new RegExp(`^${PREFIX}\\d+_\\d+$`).test(name)) throw new Error(`Refusing to create unexpected database "${name}"`);
  await withAdmin(admin, async (client) => {
    // Clear test databases left behind by runs that crashed more than an hour ago.
    const stale = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE '${PREFIX}%'`,
    );
    for (const { datname } of stale.rows) {
      const created = Number(datname.slice(PREFIX.length).split("_")[0]);
      if (/^stockroom_test_\d+_\d+$/.test(datname) && Date.now() - created > 60 * 60 * 1000) {
        await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
    }
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

export async function dropTestDatabase(name: string, admin: string): Promise<void> {
  if (!name.startsWith(PREFIX)) throw new Error(`Refusing to drop "${name}": not a test database`);
  await withAdmin(admin, (client) => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
}
