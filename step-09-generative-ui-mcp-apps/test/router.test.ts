import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company.ts";
import { setTenantTier } from "../scripts/set-tenant-tier.ts";
import { withDb } from "../src/db/client";
import { routeFromRow, SHARED_ROUTE } from "../src/db/router";
import { lookupRoute, runInTenant } from "../src/db/tenant";
import { callTool, warmUp } from "./mcp";
import { type Connection, connect, newUser } from "./oauth";

const DEMO_ORDERS = 426;

let sharedCompany: Connection; // a shared-tier company, data in the shared database
let dedicatedCompany: Connection; // an enterprise company, data in its own database
let sharedOrg: string;
let dedicatedOrg: string;

/**
 * Counts a company's orders directly in a database, as that database's owner.
 * The owner role skips row-level security on Neon (BYPASSRLS), so the count
 * names the company in its own WHERE.
 */
const ordersIn = (url: string, orgId: string) =>
  withDb(async (db) => Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1", [orgId])).rows[0]!.n), url);

const totalOrders = async (token: string) =>
  (await callTool<{ totals: { orders: number } }>("get_sales_summary", { group_by: "month" }, token)).result?.structuredContent?.totals.orders;

beforeAll(async () => {
  await warmUp();
  sharedCompany = await connect(newUser("SharedCo"));
  dedicatedCompany = await connect(newUser("EnterpriseCo"));
  sharedOrg = sharedCompany.claims.org_id as string;
  dedicatedOrg = dedicatedCompany.claims.org_id as string;

  await seedCompany(env.OWNER_DATABASE_URL, sharedOrg);
  // The enterprise company's data lives ONLY in its own database. Its row in
  // `tenants` (in the shared database) says so.
  await seedCompany(env.OWNER_DATABASE_URL_DEDICATED, dedicatedOrg);
  await setTenantTier(env.OWNER_DATABASE_URL, dedicatedOrg, "enterprise", "HYPERDRIVE_DEDICATED_1");
}, 180_000);

describe("routeFromRow: a tenants row can only pick a known database", () => {
  it("maps a shared row and an enterprise row to their routes", () => {
    expect(routeFromRow({ tier: "shared", database_binding: null })).toEqual(SHARED_ROUTE);
    expect(routeFromRow({ tier: "enterprise", database_binding: "HYPERDRIVE_DEDICATED_1" })).toEqual({ tier: "enterprise", database: "HYPERDRIVE_DEDICATED_1" });
  });

  it("refuses a binding that is not on the allow-list, a mismatched row or an unknown tier", () => {
    expect(() => routeFromRow({ tier: "enterprise", database_binding: "AUTH_DB" })).toThrow();
    expect(() => routeFromRow({ tier: "enterprise", database_binding: null })).toThrow();
    expect(() => routeFromRow({ tier: "shared", database_binding: "HYPERDRIVE_DEDICATED_1" })).toThrow();
    expect(() => routeFromRow({ tier: "platinum", database_binding: null })).toThrow();
  });
});

describe("the tenant router", () => {
  it("sends a company with no tenants row to the shared database", async () => {
    expect(await lookupRoute(sharedOrg)).toEqual(SHARED_ROUTE);
  });

  it("sends the enterprise company to its own database", async () => {
    expect(await lookupRoute(dedicatedOrg)).toEqual({ tier: "enterprise", database: "HYPERDRIVE_DEDICATED_1" });
  });

  it("serves both companies through the same tools, each from its own database", async () => {
    expect(await totalOrders(sharedCompany.accessToken)).toBe(DEMO_ORDERS);
    expect(await totalOrders(dedicatedCompany.accessToken)).toBe(DEMO_ORDERS);
  });

  it("proves which database each company's data reached", async () => {
    expect(await ordersIn(env.OWNER_DATABASE_URL, sharedOrg)).toBe(DEMO_ORDERS);
    expect(await ordersIn(env.OWNER_DATABASE_URL_DEDICATED, sharedOrg)).toBe(0);
    expect(await ordersIn(env.OWNER_DATABASE_URL_DEDICATED, dedicatedOrg)).toBe(DEMO_ORDERS);
    // The enterprise company has NO rows in the shared tables: what its tools
    // returned can only have come from its own database.
    expect(await ordersIn(env.OWNER_DATABASE_URL, dedicatedOrg)).toBe(0);
  });

  it("writes an enterprise company's new order to its own database only", async () => {
    const order = {
      customer_email: (
        await withDb((db) => runInTenant(db, { orgId: dedicatedOrg }, async (tx) => (await tx.query<{ email: string }>("SELECT email FROM customers LIMIT 1")).rows[0]!.email), env.OWNER_DATABASE_URL_DEDICATED)
      ),
      lines: [{ product: "Canola Oil 5L", quantity: 1 }],
    };
    const reply = await callTool("create_order", order, dedicatedCompany.accessToken);
    expect(reply.result?.isError, reply.result?.content[0]?.text).toBeFalsy();
    expect(await ordersIn(env.OWNER_DATABASE_URL_DEDICATED, dedicatedOrg)).toBe(DEMO_ORDERS + 1);
    expect(await ordersIn(env.OWNER_DATABASE_URL, dedicatedOrg)).toBe(0);
  });
});

describe("the tenants table is guarded like every business table", () => {
  const asConnector = <T>(orgId: string, sql: string) =>
    withDb((db) => runInTenant(db, { orgId }, async (tx) => (await tx.query(sql)).rows as T));

  it("shows a company only its own row", async () => {
    expect(await asConnector<unknown[]>(sharedOrg, "SELECT * FROM tenants")).toHaveLength(0);
    expect(await asConnector<unknown[]>(dedicatedOrg, "SELECT * FROM tenants")).toHaveLength(1);
  });

  it("cannot be changed by the Worker's role", async () => {
    await expect(asConnector(sharedOrg, `INSERT INTO tenants (org_id, tier) VALUES ('${sharedOrg}', 'shared')`)).rejects.toThrow(/permission denied/);
    await expect(asConnector(dedicatedOrg, "UPDATE tenants SET tier = 'shared', database_binding = NULL")).rejects.toThrow(/permission denied/);
  });
});
