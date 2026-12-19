import { env } from "cloudflare:workers";
import { seedCompany } from "../../scripts/seed-my-company.ts";
import { setTenantTier } from "../../scripts/set-tenant-tier.ts";
import { withDb } from "../../src/db/client";
import { runInTenant } from "../../src/db/tenant";
import { callTool, warmUp } from "../mcp";
import { type Connection, connect, newUser, type TestUser } from "../oauth";

/**
 * Two real companies for the cross-tenant suite, one on each tier:
 *
 *   shared     the shared tables, guarded by row-level security
 *   dedicated  its own database, reached through its own Hyperdrive binding
 *
 * Each has the demo sales data, an admin who is signed in through the real
 * OAuth flow, and ONE secret order that only that company may ever see: a
 * customer, a product and an order whose names carry the company's marker.
 * An attack succeeded if its marker shows up anywhere in what another company
 * received.
 */
export interface Company {
  label: "shared" | "dedicated";
  user: TestUser;
  admin: Connection;
  orgId: string;
  /** The owner's connection string for the database this company's data lives in. */
  ownerUrl: string;
  /** Appears in the secret customer, product and order of this company, and nowhere else. */
  marker: string;
  /** The number of the secret order, as create_order returned it. */
  secretOrderNo: string;
}

export interface World {
  shared: Company;
  dedicated: Company;
}

async function plantSecret(ownerUrl: string, orgId: string, marker: string): Promise<{ email: string }> {
  const email = `${marker.toLowerCase()}@secret.example`;
  await withDb(
    (db) =>
      runInTenant(db, { orgId }, async (tx) => {
        const category = await tx.query<{ id: string }>("INSERT INTO categories (org_id, name) VALUES ($1, $2) RETURNING category_id::text AS id", [orgId, `${marker} Category`]);
        await tx.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Secretville')", [orgId, `${marker} Customer`, email]);
        await tx.query("INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, $2, $3, 777)", [orgId, category.rows[0]!.id, `${marker} Product`]);
      }),
    ownerUrl,
  );
  return { email };
}

let world: Promise<World> | undefined;

/** Built once per test file. Takes about half a minute (two sign-ins and two seeds). */
export function buildWorld(): Promise<World> {
  world ??= (async () => {
    await warmUp();
    const make = async (label: Company["label"], ownerUrl: string): Promise<Company> => {
      const user = newUser(label);
      const admin = await connect(user);
      const orgId = admin.claims.org_id as string;
      await seedCompany(ownerUrl, orgId);
      return { label, user, admin, orgId, ownerUrl, marker: `SECRET-${label.toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`, secretOrderNo: "" };
    };
    const shared = await make("shared", env.OWNER_DATABASE_URL);
    const dedicated = await make("dedicated", env.OWNER_DATABASE_URL_DEDICATED);
    await setTenantTier(env.OWNER_DATABASE_URL, dedicated.orgId, "enterprise", "HYPERDRIVE_DEDICATED_1");

    for (const company of [shared, dedicated]) {
      const { email } = await plantSecret(company.ownerUrl, company.orgId, company.marker);
      // The company records its own secret order through its own tool, so the
      // order lives exactly where that company's writes go.
      const reply = await callTool<{ order_no: string }>(
        "create_order",
        { customer_email: email, lines: [{ product: `${company.marker} Product`, quantity: 3 }] },
        company.admin.accessToken,
      );
      if (reply.result?.isError) throw new Error(`could not plant ${company.label}'s secret order: ${reply.result.content[0]?.text}`);
      company.secretOrderNo = reply.result!.structuredContent!.order_no;
    }
    return { shared, dedicated };
  })();
  return world;
}

/** The text of anything a call returned, for looking for another company's secrets. */
export const everything = (reply: unknown): string => JSON.stringify(reply);

/** Every secret that belongs to a company: if any appears in what another received, that is a leak. */
export const secretsOf = (company: Company): string[] => [company.marker, company.secretOrderNo, company.orgId];
