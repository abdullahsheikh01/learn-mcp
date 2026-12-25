import { env } from "cloudflare:workers";

/**
 * The tenant router: the ONE place that turns "this company" into "this
 * database". Tools never see it. They hand their tenant context to forTenant
 * (src/db/tenant.ts), which asks the router for the connection.
 *
 * Every database is reached through Hyperdrive (query caching off), as the
 * least-privilege connector role. The Worker holds no connection string.
 */

/** Where a company's data lives. Names of Hyperdrive bindings in cloudflare.config.ts. */
export type DatabaseBinding = "HYPERDRIVE" | "HYPERDRIVE_DEDICATED_1";

export type Tier = "shared" | "enterprise";

/** A company's route: its tier, and the binding that reaches its database. */
export interface Route {
  tier: Tier;
  database: DatabaseBinding;
}

/** Shared-tier companies, and any company without a row in `tenants`. */
export const SHARED_ROUTE: Route = { tier: "shared", database: "HYPERDRIVE" };

// An allow-list, written out: a value in the tenants table can only pick one of
// these, never name an arbitrary binding or connection string.
const DEDICATED_BINDINGS: readonly string[] = ["HYPERDRIVE_DEDICATED_1"];

/** Checks a `tenants` row and turns it into a route. Throws on anything unexpected, so a bad row fails closed. */
export function routeFromRow(row: { tier: string; database_binding: string | null }): Route {
  if (row.tier === "shared" && row.database_binding === null) return SHARED_ROUTE;
  if (row.tier === "enterprise" && row.database_binding !== null && DEDICATED_BINDINGS.includes(row.database_binding)) {
    return { tier: "enterprise", database: row.database_binding as DatabaseBinding };
  }
  throw new Error("The tenants table holds a route this server doesn't know. Fix the row with npm run db:tenant.");
}

/** The Hyperdrive connection string for a binding. */
export function connectionStringFor(database: DatabaseBinding): string {
  switch (database) {
    case "HYPERDRIVE":
      return env.HYPERDRIVE.connectionString;
    case "HYPERDRIVE_DEDICATED_1":
      return env.HYPERDRIVE_DEDICATED_1.connectionString;
    default: {
      // Reached only if a value outside the type got through (a bad cast).
      const unknown: never = database;
      throw new Error(`No database is bound as "${String(unknown)}"`);
    }
  }
}
