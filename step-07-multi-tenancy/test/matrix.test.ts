import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { runInTenant } from "../src/db/tenant";
import { likePattern } from "../src/sales/orders";
import { findLeaks, MUST_SHOW_OWN, ORG_A, ORG_B, realSession, type Session, seedMatrixCompanies, type ToolQueries, REAL_QUERIES } from "./matrix";

// The data matrix (book lesson 19.12) and its planted bugs. A test that has
// never failed proves nothing, so each bug below is planted ON PURPOSE, and the
// matrix (or the query check) must catch it before the bug is removed again.
// Everything a bug changes is rolled back, so no other test file sees it.

const asOwner = <T>(fn: (db: Client) => Promise<T>) => withDb(fn, env.OWNER_DATABASE_URL);

beforeAll(async () => {
  await asOwner(seedMatrixCompanies);
}, 60_000);

/** The connector's own connection, as the Worker has it (through Hyperdrive). */
const asConnector = <T>(fn: (db: Client) => Promise<T>) => withDb(fn);

describe("the data matrix, on the real server", () => {
  it("finds no leak: no table, no tool query, no write crosses a company", async () => {
    expect(await asConnector((db) => findLeaks(realSession(db)))).toEqual([]);
  }, 60_000);

  it("shows each company its own data", async () => {
    const orders = await asConnector((db) => runInTenant(db, { orgId: ORG_A }, async (tx) => (await tx.query("SELECT order_no FROM orders")).rows));
    expect(orders).toEqual([{ order_no: "ALPHA-1" }]);
  });
});

describe("planted bug 1: a policy whose WITH CHECK is true", () => {
  // The owner changes the policy inside a transaction and then acts as the
  // connector's role (SET LOCAL ROLE); ROLLBACK puts everything back.
  async function withBrokenPolicy(change: string, run: (session: Session) => Promise<string[]>): Promise<string[]> {
    return asOwner(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query(change);
        // Let the owner become the test's limited role for this transaction only.
        const role = env.TEST_CONNECTOR_ROLE;
        // PostgreSQL 16 and later: the owner made this role, so it may grant itself the right to SET ROLE to it.
        await db.query(`GRANT ${role} TO CURRENT_USER WITH SET TRUE`);
        const session: Session = {
          async as(orgId, fn) {
            await db.query("SAVEPOINT matrix");
            try {
              await db.query(`SET LOCAL ROLE ${role}`);
              if (orgId !== null) await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
              return await fn(db);
            } finally {
              await db.query("ROLLBACK TO SAVEPOINT matrix");
            }
          },
        };
        return await run(session);
      } finally {
        await db.query("ROLLBACK");
      }
    });
  }

  it("is caught by the matrix", async () => {
    const leaks = await withBrokenPolicy("ALTER POLICY tenant_isolation ON orders WITH CHECK (true)", (session) => findLeaks(session));
    expect(leaks).toContain("orders accepted a row written for another company");
  }, 60_000);

  it("and the matrix is clean again once the policy is back (the same harness, no bug)", async () => {
    const leaks = await withBrokenPolicy("SELECT 1", (session) => findLeaks(session));
    expect(leaks).toEqual([]);
  }, 60_000);
});

describe("planted bug 2: a query outside forTenant", () => {
  // A tool that sets the company for the session (set_config(..., false)) and
  // never for the transaction. The next call on that pooled connection that
  // forgets to name a company inherits it.
  const leakySession = (db: Client): Session => ({
    async as(orgId, fn) {
      if (orgId !== null) await db.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);
      return fn(db);
    },
  });

  it("is caught by the matrix: a call with no company still sees the last company's rows", async () => {
    const leaks = await asConnector(async (db) => {
      try {
        return await findLeaks(leakySession(db));
      } finally {
        await db.query("RESET app.tenant_id");
      }
    });
    expect(leaks.some((l) => l.startsWith("with no company named"))).toBe(true);
  }, 60_000);

  it("and forTenant leaves nothing behind on the connection", async () => {
    const left = await asConnector(async (db) => {
      await runInTenant(db, { orgId: ORG_A }, async () => undefined);
      return (await db.query<{ v: string | null }>("SELECT current_setting('app.tenant_id', true) AS v")).rows[0]!.v;
    });
    // Postgres reports a setting that was set and ended in a transaction as an empty string.
    expect(left === null || left === "").toBe(true);
  });
});

describe("planted bug 3: a tool query with no org_id in its WHERE clause", () => {
  // list_orders with the company filter forgotten. Row-level security still
  // hides the other company's rows, so the data matrix stays green: it can't
  // see this bug. Only a check of the QUERIES, run where row-level security
  // doesn't apply, can.
  const BUGGY_SQL = `SELECT o.order_no, cu.name AS customer FROM orders AS o JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id`;
  const buggy: ToolQueries = { ...REAL_QUERIES, list_orders: async (db) => (await db.query(BUGGY_SQL)).rows };

  it("is NOT caught by the matrix", async () => {
    // Our buggy list_orders still returns only the company's own rows, thanks to the policies.
    const leaks = await asConnector((db) => findLeaks(realSession(db), buggy));
    expect(leaks).toEqual([]);
  }, 60_000);

  /** Runs every query as company A on the owner's connection (which skips row-level security), and reports what comes back of company B's. */
  async function queryCheck(queries: ToolQueries): Promise<string[]> {
    const found: string[] = [];
    await asOwner(async (db) => {
      for (const [name, run] of Object.entries(queries)) {
        // No transaction, no company named: nothing but the query's own WHERE org_id can keep B's rows out.
        const text = JSON.stringify(await run(db, ORG_A));
        if (text.includes("Beta")) found.push(name);
        if (MUST_SHOW_OWN.includes(name) && !text.includes("Alpha")) found.push(`${name} (own data missing)`);
      }
    });
    return found;
  }

  it("IS caught by the query check, which passes on the real queries", async () => {
    expect(await queryCheck(REAL_QUERIES)).toEqual([]);
    expect(await queryCheck(buggy)).toEqual(["list_orders"]);
  }, 60_000);
});

describe("likePattern", () => {
  it("matches typed text literally, not as a LIKE pattern", () => {
    expect(likePattern("50%_off")).toBe("%50\\%\\_off%");
  });
});
