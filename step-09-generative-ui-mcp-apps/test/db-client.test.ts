import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";

describe("withDb", () => {
  // The point of the error listener and the try/finally: a database that
  // can't be reached gives the caller an ordinary rejected promise it can turn
  // into a recoverable tool error, never an uncaught exception.
  it("turns a refused connection into a normal error", async () => {
    let ranQuery = false;
    await expect(
      withDb(async (db) => {
        ranQuery = true;
        return db.query("SELECT 1");
      }, env.UNREACHABLE_DATABASE_URL),
    ).rejects.toThrow();
    expect(ranQuery).toBe(false);
  });
});

describe("the test database", () => {
  it("is this run's own database, migrated, and holds the demo company", async () => {
    // As the owner: the connector can't read schema_migrations, and sees no
    // company's rows until one is named (test/matrix.test.ts).
    const result = await withDb((db) =>
      db.query<{ db: string; migrations: number; demo_orders: number }>(
        `SELECT current_database() AS db,
                (SELECT count(*)::int FROM schema_migrations) AS migrations,
                (SELECT count(*)::int FROM orders WHERE org_id = 'demo') AS demo_orders`,
      ),
      env.OWNER_DATABASE_URL,
    );
    const row = result.rows[0]!;
    expect(row.db).toMatch(/^stockroom_test_\d+_\d+$/);
    expect(row.migrations).toBe(10);
    expect(row.demo_orders).toBe(426);
  });
});
