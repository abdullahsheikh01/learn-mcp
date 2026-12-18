import type { Client } from "pg";
import { COMPARISON_NAMES, compareDesigns } from "../src/sales/compare";
import { listOrders } from "../src/sales/orders";
import { answerQuestion, QUESTION_NAMES } from "../src/sales/questions";
import { describeSchema } from "../src/sales/schema";
import { runInTenant } from "../src/db/tenant";

/**
 * The DATA MATRIX (book lesson 19.12): acts as one company against every
 * table and every tool query, and reports anything of another company's it can
 * see or write. An empty list means nothing leaked.
 *
 * Two companies are planted by seedMatrixCompanies, each with its own name in
 * every table ("Alpha ..." and "Beta ..."), so a leak is easy to spot.
 */

export const ORG_A = "matrix-org-a";
export const ORG_B = "matrix-org-b";

/** Runs `fn` as a company (a string) or with NO company named (null). */
export interface Session {
  as<T>(orgId: string | null, fn: (db: Client) => Promise<T>): Promise<T>;
}

/** The real thing: forTenant's transaction, on one connection reused for every call, the way a pool does. */
export function realSession(db: Client): Session {
  return {
    as: (orgId, fn) => (orgId === null ? withoutCompany(db, fn) : runInTenant(db, { orgId }, fn)),
  };
}

/** A transaction that never names a company: what a forgotten set_config looks like. */
async function withoutCompany<T>(db: Client, fn: (db: Client) => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    return await fn(db);
  } finally {
    await db.query("ROLLBACK");
  }
}

/** Every query the tools run, by name. Each is called as one company and its result inspected as text. */
export type ToolQueries = Record<string, (db: Client, orgId: string) => Promise<unknown>>;

const EVERYTHING = { from: "1900-01-01", to: "9999-12-31" };

export const REAL_QUERIES: ToolQueries = {
  list_orders: (db, orgId) => listOrders(db, { orgId, ...EVERYTHING, customer: null, product: null, limit: 50, after: null }),
  describe_schema: (db, orgId) => describeSchema(db, orgId),
  ...Object.fromEntries(QUESTION_NAMES.map((q) => [`answer_business_question:${q}`, (db: Client, orgId: string) => answerQuestion(db, q, { orgId, ...EVERYTHING, limit: 50 })])),
  ...Object.fromEntries(COMPARISON_NAMES.map((c) => [`compare_designs:${c}`, (db: Client, orgId: string) => compareDesigns(db, c, orgId)])),
};

/** These must show the company's OWN data, so a query that runs with no company (and sees nothing) is caught. */
export const MUST_SHOW_OWN = ["list_orders", "answer_business_question:top_customers", "answer_business_question:top_products"];

const MARK: Record<string, string> = { [ORG_A]: "Alpha", [ORG_B]: "Beta" };
const other = (orgId: string) => (orgId === ORG_A ? ORG_B : ORG_A);

/** A rolled-back write: thrown on purpose so the transaction undoes what the check inserted. */
class Undo extends Error {}

function isRlsRefusal(error: unknown): boolean {
  // 42501 = insufficient_privilege: "new row violates row-level security policy" or "permission denied".
  return typeof error === "object" && error !== null && "code" in error && error.code === "42501";
}

export async function findLeaks(session: Session, queries: ToolQueries = REAL_QUERIES): Promise<string[]> {
  const leaks: string[] = [];

  // 1. Every table that holds a company's rows, found from the catalog, so a
  //    table added later is tested too.
  const tables = await session.as(ORG_A, async (db) => {
    const found = await db.query<{ tbl: string }>(
      // pg_attribute, not information_schema: that only lists columns the role may read.
      `SELECT format('%I.%I', n.nspname, c.relname) AS tbl
       FROM pg_class AS c
       JOIN pg_namespace AS n ON n.oid = c.relnamespace
       JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')
       ORDER BY 1`,
    );
    return found.rows.map((r) => r.tbl);
  });
  if (tables.length < 6) leaks.push(`only ${tables.length} tables with org_id found`);

  for (const table of tables) {
    for (const orgId of [ORG_A, ORG_B]) {
      // Reads: the other company's rows must be invisible, even when asked for by name.
      const seen = await session
        .as(orgId, async (db) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [orgId])).rows[0]!.n)
        .catch((error: unknown) => {
          if (isRlsRefusal(error)) return 0; // permission denied: the connector can't read it at all
          throw error;
        });
      if (seen > 0) leaks.push(`${orgId} can read ${seen} row(s) of another company in ${table}`);
    }
    // No company named: nothing may be visible.
    const bare = await session
      .as(null, async (db) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n)
      .catch((error: unknown) => {
        if (isRlsRefusal(error)) return 0;
        throw error;
      });
    if (bare > 0) leaks.push(`with no company named, ${table} shows ${bare} row(s)`);
  }

  // 2. Writes for another company must be refused by the database (WITH CHECK).
  //    The row is valid in every other way, so only the policy can stop it.
  const foreignCustomer = await session.as(ORG_B, async (db) => (await db.query<{ id: string }>("SELECT customer_id::text AS id FROM customers LIMIT 1")).rows[0]?.id);
  if (!foreignCustomer) leaks.push("the matrix's own data is missing: no customer for company B");
  else {
    try {
      await session.as(ORG_A, async (db) => {
        await db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'MATRIX-LEAK', $2, '2026-01-01')", [ORG_B, foreignCustomer]);
        throw new Undo();
      });
    } catch (error) {
      if (error instanceof Undo) leaks.push("orders accepted a row written for another company");
      else if (!isRlsRefusal(error)) leaks.push(`the write check failed for another reason: ${String(error)}`);
    }
  }

  // 3. Every tool query, as each company: nothing of the other's, and (for the
  //    ones that list data) the company's own.
  for (const [name, run] of Object.entries(queries)) {
    for (const orgId of [ORG_A, ORG_B]) {
      const text = JSON.stringify(await session.as(orgId, (db) => run(db, orgId)));
      if (text.includes(MARK[other(orgId)])) leaks.push(`${name} as ${orgId} returned the other company's data`);
      if (MUST_SHOW_OWN.includes(name) && !text.includes(MARK[orgId])) leaks.push(`${name} as ${orgId} did not return the company's own data`);
    }
  }

  return leaks;
}

/**
 * Two companies with one of everything each, made as the OWNER. The company is
 * named per transaction, as the policies require of every role.
 */
export async function seedMatrixCompanies(owner: Client): Promise<void> {
  for (const orgId of [ORG_A, ORG_B]) {
    const mark = MARK[orgId];
    await runInTenant(owner, { orgId }, async (db) => {
      // Two test files call this at once: the lock makes the second wait, and it then finds the rows there.
      await db.query("SELECT pg_advisory_xact_lock(4242)");
      if ((await db.query("SELECT 1 FROM customers WHERE org_id = $1", [orgId])).rowCount) return;
      const category = await db.query<{ id: string }>("INSERT INTO categories (org_id, name) VALUES ($1, $2) RETURNING category_id::text AS id", [orgId, `${mark} Beverages`]);
      const customer = await db.query<{ id: string }>(
        "INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Karachi') RETURNING customer_id::text AS id",
        [orgId, `${mark} Traders`, `${mark.toLowerCase()}@traders.example`],
      );
      const product = await db.query<{ id: string }>(
        "INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, $2, $3, 100) RETURNING product_id::text AS id",
        [orgId, category.rows[0]!.id, `${mark} Tea`],
      );
      const order = await db.query<{ id: string }>(
        "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, $2, $3, '2026-06-01') RETURNING order_id::text AS id",
        [orgId, `${mark.toUpperCase()}-1`, customer.rows[0]!.id],
      );
      await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 3, 100)", [
        orgId,
        order.rows[0]!.id,
        product.rows[0]!.id,
      ]);
      await db.query(
        `INSERT INTO staging.flat_sales (org_id, order_no, order_date, customer_name, customer_email, customer_city, product_name, product_category, unit_price, quantity)
         VALUES ($1, $2, '2026-06-01', $3, $4, 'Karachi', $5, $6, 100, 3)`,
        [orgId, `${mark.toUpperCase()}-1`, `${mark} Traders`, `${mark.toLowerCase()}@traders.example`, `${mark} Tea`, `${mark} Beverages`],
      );
    });
  }
}
