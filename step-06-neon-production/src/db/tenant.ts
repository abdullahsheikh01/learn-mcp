import type { Client } from "pg";
import { withDb } from "./client";

/**
 * Who a database call is for. `orgId` comes from the VERIFIED token (see
 * src/index.ts), never from a tool's input.
 */
export interface TenantContext {
  orgId: string;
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
 *   its `WHERE org_id = ...`.
 * - Everything in `fn` commits together or not at all, which is also what
 *   create_order needs.
 *
 * This is the ONLY way a tool reaches the database.
 */
export function forTenant<T>(ctx: TenantContext, fn: (db: Client) => Promise<T>): Promise<T> {
  return withDb((db) => runInTenant(db, ctx, fn));
}

/**
 * The transaction itself, on a connection you already have. forTenant uses it;
 * the data-matrix test uses it to run many companies over ONE connection, the
 * way a pool does.
 */
export async function runInTenant<T>(db: Client, ctx: TenantContext, fn: (db: Client) => Promise<T>): Promise<T> {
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
