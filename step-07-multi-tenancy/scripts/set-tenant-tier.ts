/**
 * Records which database a company's data lives in (the `tenants` table in the
 * SHARED database). An admin script you run by hand: the MCP server never takes
 * a company from anyone, and its role can only read this table.
 *
 *   npm run db:tenant -- --org <organization-id> --tier enterprise --binding HYPERDRIVE_DEDICATED_1
 *   npm run db:tenant -- --org <organization-id> --tier shared
 *   npm run db:tenant -- --org <organization-id> --env-file .dev.vars.step-07
 *
 * Without --tier it only shows the company's current row. Moving a company that
 * already has data between databases is a data migration, not this script: copy
 * its rows first, then change the row.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget, loadDatabaseUrl } from "./db-env.ts";

const BINDINGS = ["HYPERDRIVE_DEDICATED_1"];

export async function setTenantTier(connectionString: string, orgId: string, tier: "shared" | "enterprise", binding: string | null): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) throw new Error(`"${orgId}" doesn't look like an organization ID.`);
  if (tier === "enterprise" && (!binding || !BINDINGS.includes(binding))) throw new Error(`An enterprise company needs --binding, one of: ${BINDINGS.join(", ")}`);
  if (tier === "shared" && binding) throw new Error("A shared company has no binding of its own.");
  const client = new pg.Client({ connectionString });
  client.on("error", (err) => console.error(`database connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    // Row-level security applies to the owner too, so name the company.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`,
      [orgId, tier, binding],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { org: { type: "string" }, tier: { type: "string" }, binding: { type: "string" }, "env-file": { type: "string", default: ".dev.vars" } },
  });
  const envFile = values["env-file"];
  try {
    if (!values.org) throw new Error("Pass --org <organization-id>.");
    const url = loadDatabaseUrl(envFile);
    console.log(`Shared database: ${describeTarget(url, envFile)}`);
    if (values.tier === undefined) {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [values.org]);
        const { rows } = await client.query("SELECT tier, database_binding FROM tenants WHERE org_id = $1", [values.org]);
        console.log(rows[0] ? JSON.stringify(rows[0]) : "No row: this company uses the shared tables.");
        await client.query("ROLLBACK");
      } finally {
        await client.end();
      }
    } else {
      if (values.tier !== "shared" && values.tier !== "enterprise") throw new Error('--tier must be "shared" or "enterprise".');
      await setTenantTier(url, values.org, values.tier, values.binding ?? null);
      console.log(`Set ${values.org} to ${values.tier}${values.binding ? ` (${values.binding})` : ""}.`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
