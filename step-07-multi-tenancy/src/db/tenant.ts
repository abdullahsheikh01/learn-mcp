import type { Client } from "pg";
import { withDb } from "./client";
import { connectionStringFor, type DatabaseBinding, routeFromRow, SHARED_ROUTE, type Route } from "./router";

/** Who a transaction is for. `orgId` comes from the VERIFIED token, never from a tool's input. */
export interface TenantScope {
  orgId: string;
}

/**
 * A company and the database its data lives in. The tenant context
 * (src/tenant/context.ts) has exactly these fields, so a tool just passes its
 * context on; it never reads `database` or the tier.
 */
export interface RoutedScope extends TenantScope {
  database: DatabaseBinding;
}

/**
 * Runs `fn` inside ONE transaction that names the company, as the book's
 * lessons 19.8 and 19.9 teach:
 *
 *   BEGIN; SELECT set_config('app.tenant_id', $1, true); ...queries...; COMMIT;
 *
 * - `true` makes the setting last for this transaction only. When it ends the
 *   setting is gone, so a pooled connection never carries a company over to
 *   the next request. (A session-level SET would.)
 * - The company is a PARAMETER, never pasted into the SQL.
 * - The row-level security policies read the setting, so every query in `fn`
 *   sees, updates and writes only this company's rows, even one that forgot
 *   its `WHERE org_id = ...`. That holds in the shared database and in a
 *   dedicated one, which has the same policies.
 * - Everything in `fn` commits together or not at all, which is also what
 *   create_order needs.
 * - Which database the connection goes to is the tenant router's decision
 *   (src/db/router.ts): the same code serves a shared and a dedicated company.
 *
 * This is the ONLY way a tool reaches the database.
 */
export function forTenant<T>(ctx: RoutedScope, fn: (db: Client) => Promise<T>): Promise<T> {
  return withDb((db) => runInTenant(db, ctx, fn), connectionStringFor(ctx.database));
}

/**
 * The transaction itself, on a connection you already have. forTenant uses it;
 * the data-matrix test uses it to run many companies over ONE connection, the
 * way a pool does.
 */
export async function runInTenant<T>(db: Client, ctx: TenantScope, fn: (db: Client) => Promise<T>): Promise<T> {
  // An empty company would set the setting to '' and match no row, which is
  // safe, but it is always a bug upstream, so say so instead of returning nothing.
  if (typeof ctx.orgId !== "string" || ctx.orgId.length === 0) throw new Error("forTenant needs the company from the verified token");
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // A failed ROLLBACK (a dropped connection) must not hide the real error.
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/**
 * Which database a company uses: its own row in `tenants`, read from the SHARED
 * database inside that company's transaction (so row-level security applies to
 * this lookup too). A company with no row is shared. If the lookup itself fails
 * the request fails: it never guesses "shared" for a company that may not be.
 */
export async function lookupRoute(orgId: string): Promise<Route> {
  const rows = await forTenant({ orgId, database: SHARED_ROUTE.database }, async (db) =>
    (await db.query<{ tier: string; database_binding: string | null }>("SELECT tier, database_binding FROM tenants WHERE org_id = $1", [orgId])).rows,
  );
  return rows[0] ? routeFromRow(rows[0]) : SHARED_ROUTE;
}
