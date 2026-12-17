/**
 * Copies the demo company's sample sales (and its old flat spreadsheet) into
 * YOUR company, so your signed-in
 * account sees data when the tools run.
 *
 *   npm run db:seed -- --org <your-organization-id>
 *   npm run db:seed -- --org <your-organization-id> --env-file .dev.vars.step-05
 *
 * Your organization ID is the company you chose when you signed in (step 4).
 * It lives in this step's D1 sign-in database, not in Neon. Ask Claude to look
 * it up with `npx cf d1 query <AUTH_DB id> --local --sql '...'` (drop --local
 * for the deployed database), joining organization, member and user on your
 * email. Local and deployed sign-ins are different databases, so they give
 * different IDs: seed each one into the branch that server uses.
 *
 * Safe to run twice: every row is matched by its natural key (category name,
 * customer email, product name, order number), and rows that already exist are
 * left alone. Runs as ONE transaction, so you get all of it or none.
 *
 * This is an admin script you run by hand. The MCP server never takes a
 * company ID from anyone: it reads it from the verified token.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget, loadDatabaseUrl } from "./db-env.ts";

const DEMO_ORG = "demo";

/** Copies every demo row into `orgId`. Returns how many rows each table gained. */
export async function seedCompany(connectionString: string, orgId: string): Promise<Record<string, number>> {
  if (orgId === DEMO_ORG) throw new Error("Pick your own organization ID, not the demo company.");
  // Better Auth IDs are short random strings; anything else is a mistake.
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) throw new Error(`"${orgId}" doesn't look like an organization ID.`);

  const client = new pg.Client({ connectionString });
  client.on("error", (err) => console.error(`database connection error: ${err.message}`));
  await client.connect();
  const added: Record<string, number> = {};
  try {
    await client.query("BEGIN");

    // Each step maps the demo company's IDs to the target company's IDs
    // through a natural key, because the target's rows get new IDs.
    added.categories = (await client.query(
      `INSERT INTO categories (org_id, name)
       SELECT $1, name FROM categories WHERE org_id = $2
       ON CONFLICT (org_id, name) DO NOTHING`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    added.customers = (await client.query(
      `INSERT INTO customers (org_id, name, email, city)
       SELECT $1, name, email, city FROM customers WHERE org_id = $2
       ON CONFLICT (org_id, email) DO NOTHING`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    added.products = (await client.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1, mine.category_id, p.name, p.list_price
       FROM products AS p
       JOIN categories AS demo ON demo.org_id = p.org_id AND demo.category_id = p.category_id
       JOIN categories AS mine ON mine.org_id = $1 AND mine.name = demo.name
       WHERE p.org_id = $2
       ON CONFLICT (org_id, name) DO NOTHING`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    added.orders = (await client.query(
      `INSERT INTO orders (org_id, order_no, customer_id, order_date)
       SELECT $1, o.order_no, mine.customer_id, o.order_date
       FROM orders AS o
       JOIN customers AS demo ON demo.org_id = o.org_id AND demo.customer_id = o.customer_id
       JOIN customers AS mine ON mine.org_id = $1 AND mine.email = demo.email
       WHERE o.org_id = $2
       ON CONFLICT (org_id, order_no) DO NOTHING`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    added.order_items = (await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, my_order.order_id, my_product.product_id, oi.quantity, oi.unit_price
       FROM order_items AS oi
       JOIN orders   AS demo_order   ON demo_order.org_id = oi.org_id AND demo_order.order_id = oi.order_id
       JOIN products AS demo_product ON demo_product.org_id = oi.org_id AND demo_product.product_id = oi.product_id
       JOIN orders   AS my_order     ON my_order.org_id = $1 AND my_order.order_no = demo_order.order_no
       JOIN products AS my_product   ON my_product.org_id = $1 AND my_product.name = demo_product.name
       WHERE oi.org_id = $2
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    // The old spreadsheet too, so compare_designs has something to compare.
    // Its rows have no natural key (that is part of what's wrong with it), so
    // it is copied only if the company has none of it yet.
    added.flat_sales = (await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_no, order_date, customer_name, customer_email, customer_city,
          product_name, product_category, unit_price, quantity)
       SELECT $1, order_no, order_date, customer_name, customer_email, customer_city,
              product_name, product_category, unit_price, quantity
       FROM staging.flat_sales
       WHERE org_id = $2
         AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)
       ORDER BY row_no`,
      [orgId, DEMO_ORG],
    )).rowCount ?? 0;

    await client.query("COMMIT");
    return added;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      org: { type: "string" },
      "env-file": { type: "string", default: ".dev.vars" },
    },
  });
  const envFile = values["env-file"];
  try {
    if (!values.org) throw new Error("Give your organization ID: npm run db:seed -- --org <id>");
    const url = loadDatabaseUrl(envFile);
    console.log(`Seeding company ${values.org} on ${describeTarget(url, envFile)}`);
    const added = await seedCompany(url, values.org);
    console.log("Rows added:", added);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
