import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { runInTenant } from "../src/db/tenant";
import { createOrder } from "../src/sales/orders";
import { ORG_A, ORG_B, seedMatrixCompanies } from "./matrix";

// The gaps row-level security doesn't cover by itself (book lesson 19.10), and
// the role it relies on. Read-only checks of the catalog, plus a few attempts.

const asOwner = <T>(fn: (db: Client) => Promise<T>) => withDb(fn, env.OWNER_DATABASE_URL);
const asConnector = <T>(fn: (db: Client) => Promise<T>) => withDb(fn);

describe("the connector role", () => {
  it("does not bypass row-level security, can't create roles or databases, and is no superuser", async () => {
    const roles = await asOwner((db) =>
      db.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
        "SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname IN ('stockroom_connector', $1)",
        [env.TEST_CONNECTOR_ROLE],
      ),
    );
    expect(roles.rows.map((r) => r.rolname).sort()).toEqual(["stockroom_connector", env.TEST_CONNECTOR_ROLE].sort());
    for (const role of roles.rows) {
      expect(role, role.rolname).toMatchObject({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
    }
  });

  it("can't change the schema, truncate a table, or update or delete a row", async () => {
    for (const sql of [
      "CREATE TABLE sneaky (id int)",
      "ALTER TABLE orders DISABLE ROW LEVEL SECURITY",
      "DROP POLICY tenant_isolation ON orders",
      "TRUNCATE orders",
      "UPDATE customers SET city = 'x'",
      "DELETE FROM orders",
      "SELECT * FROM schema_migrations",
    ]) {
      await expect(asConnector((db) => db.query(sql)), sql).rejects.toMatchObject({ code: expect.stringMatching(/^42/) });
    }
  });

  it("is connected as the limited role, never the owner", async () => {
    const user = await asConnector(async (db) => (await db.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u);
    expect(user).toBe(env.TEST_CONNECTOR_ROLE);
  });
});

describe("row-level security is set up on every business table", () => {
  it("is enabled and forced, with a policy that has a real USING and WITH CHECK", async () => {
    const tables = await asOwner((db) =>
      db.query<{ tbl: string; enabled: boolean; forced: boolean; policies: number; weak: number }>(
        `SELECT format('%I.%I', n.nspname, c.relname) AS tbl, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname) AS policies,
                -- a policy with no check, or one that is just "true", checks nothing
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname
                   AND (p.with_check IS NULL OR p.with_check = 'true' OR p.qual IS NULL OR p.qual = 'true')) AS weak
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
         WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')`,
      ),
    );
    expect(tables.rows.length).toBeGreaterThanOrEqual(10);
    for (const t of tables.rows) expect(t, t.tbl).toMatchObject({ enabled: true, forced: true, weak: 0 });
    for (const t of tables.rows) expect(t.policies, t.tbl).toBeGreaterThan(0);
  });
});

describe("the gaps row-level security doesn't close", () => {
  it("has no SECURITY DEFINER function in the business schemas", async () => {
    const found = await asOwner((db) =>
      db.query(
        `SELECT p.proname FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname IN ('public', 'staging')`,
      ),
    );
    expect(found.rows).toEqual([]);
  });

  it("has no materialized view, and every view is security_invoker", async () => {
    const found = await asOwner((db) =>
      db.query(
        `SELECT c.relname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('public', 'staging')
           AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions @> ARRAY['security_invoker=true'], false)))`,
      ),
    );
    expect(found.rows).toEqual([]);
  });

  it("gives neither role the right to TRUNCATE any business table", async () => {
    const found = await asOwner((db) =>
      db.query<{ tbl: string; connector: boolean; owner: boolean; super: boolean }>(
        `SELECT format('%I.%I', n.nspname, c.relname) AS tbl,
                has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS connector,
                has_table_privilege(current_user, c.oid, 'TRUNCATE') AS owner,
                (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
         WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')`,
      ),
    );
    expect(found.rows.length).toBeGreaterThanOrEqual(10);
    for (const t of found.rows) {
      expect(t.connector, `${t.tbl} (connector)`).toBe(false);
      // A superuser (a local Postgres) has every right, whatever REVOKE says.
      if (!t.super) expect(t.owner, `${t.tbl} (owner)`).toBe(false);
    }
  });

  it("answers 'not found' identically for a missing row and another company's row", async () => {
    await asOwner(seedMatrixCompanies);
    const params = { orderDate: "2026-06-02", orderNo: "X-1", lines: [{ product: "Alpha Tea", quantity: 1 }] };
    // company B asks for company A's customer, then for one nobody has.
    const [theirs, nobody] = await Promise.all([
      asConnector((db) => runInTenant(db, { orgId: ORG_B }, (tx) => createOrder(tx, { orgId: ORG_B, customerEmail: "alpha@traders.example", ...params }))),
      asConnector((db) => runInTenant(db, { orgId: ORG_B }, (tx) => createOrder(tx, { orgId: ORG_B, customerEmail: "nobody@traders.example", ...params }))),
    ]);
    expect(theirs.ok).toBe(false);
    expect(nobody.ok).toBe(false);
    const clean = (r: typeof theirs, email: string) => (r.ok ? "" : r.problem.replace(email, "<email>"));
    expect(clean(theirs, "alpha@traders.example")).toBe(clean(nobody, "nobody@traders.example"));
    expect(ORG_A).not.toBe(ORG_B);
  });
});
