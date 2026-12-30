import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company.ts";
import { createAuth } from "../src/auth/auth";
import { withDb } from "../src/db/client";
import type { Row } from "../src/sales/questions";
import { callTool, request, warmUp } from "./mcp";
import { type Connection, connect, newUser } from "./oauth";

// These tests run against this run's own Postgres database (created and
// migrated by test/node/global-setup.ts), not a mock: a mock can't tell us a
// SQL statement is wrong or that a join forgot org_id.

interface Answer {
  question: string;
  period: { from?: string; to?: string };
  rows: Row[];
}
interface Comparison {
  flat: Row[];
  normalized: Row[];
  differences: string[];
  explanation: string;
}
interface Schema {
  tables: {
    table: string;
    rowsForYourCompany: number;
    primaryKey: string[];
    foreignKeys: { columns: string[]; references: string }[];
    unique: string[][];
  }[];
}

// The demo data's known totals (migrations 0001 to 0004).
const DEMO_REVENUE = 6_794_357;
const DEMO_ORDERS = 426;

const ask = (token: string, args: Record<string, unknown>) => callTool<Answer>("answer_business_question", args, token);

async function addMember(userId: string, organizationId: string, role: "admin" | "member") {
  const auth = createAuth({ database: env.AUTH_DB, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET, allowedRedirectUris: [] });
  await auth.api.addMember({ body: { userId, organizationId, role } });
}

let alice: Connection; // her company is seeded with the demo data
let bob: Connection; // his own company has no sales at all

beforeAll(async () => {
  await warmUp();
  alice = await connect(newUser("Alice"));
  bob = await connect(newUser("Bob"));
  await seedCompany(env.OWNER_DATABASE_URL, alice.claims.org_id as string);
}, 120_000);

describe("the tools the model sees", () => {
  it("lists the sales and company tools; only create_order and the admin tools write", async () => {
    const listed = await request<{ tools: { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[] }>(
      "tools/list",
      {},
      undefined,
      alice.accessToken,
    );
    const tools = listed.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "add_policy_document",
        "answer_business_question",
        "find_products",
        "search_sales_policy",
        "compare_designs",
        "create_order",
        "describe_schema",
        "get_company_settings",
        "get_sales_summary",
        "invite_member",
        "list_company_members",
        "list_my_companies",
        "list_orders",
        "open_order_form",
        "remove_member",
        "update_company_settings",
      ].sort(),
    );
    for (const tool of tools) {
      const writes = ["add_policy_document", "create_order", "update_company_settings", "invite_member", "remove_member"];
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
      // Each description says when to use it.
      expect(tool.description, tool.name).toMatch(/Use this/);
    }
    const answer = tools.find((t) => t.name === "answer_business_question")!;
    expect(answer.description).toContain("monthly_revenue");
    expect(answer.description).toContain("never accepts SQL");
  });
});

describe("answer_business_question", () => {
  it("gives the company's totals with average_order_value", async () => {
    const response = await ask(alice.accessToken, { question: "average_order_value" });
    expect(response.result?.isError).toBeFalsy();
    const row = response.result!.structuredContent!.rows[0]!;
    expect(row.orders).toBe(DEMO_ORDERS);
    expect(row.revenue).toBe(DEMO_REVENUE);
    expect(row.average_order_value).toBe(15949.19);
  });

  it("splits the same revenue into 12 months", async () => {
    const response = await ask(alice.accessToken, { question: "monthly_revenue" });
    const rows = response.result!.structuredContent!.rows;
    expect(rows.map((r) => r.month)).toEqual([
      "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05",
      "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11",
    ]);
    const total = rows.reduce((sum, r) => sum + Number(r.revenue), 0);
    expect(Math.round(total)).toBe(DEMO_REVENUE);
  });

  it("honours a date range and a limit", async () => {
    const july = await ask(alice.accessToken, { question: "monthly_revenue", from: "2026-07-01", to: "2026-07-31" });
    expect(july.result!.structuredContent!.rows.map((r) => r.month)).toEqual(["2026-07"]);
    expect(july.result!.structuredContent!.period).toEqual({ from: "2026-07-01", to: "2026-07-31" });

    const top = await ask(alice.accessToken, { question: "top_products", limit: 3 });
    const rows = top.result!.structuredContent!.rows;
    expect(rows).toHaveLength(3);
    expect(rows[0]!.product).toBe("Canola Oil 5L");
  });

  it("answers the other questions from the demo data", async () => {
    const top = await ask(alice.accessToken, { question: "top_customers", limit: 1 });
    expect(top.result!.structuredContent!.rows[0]!.customer).toBe("Al-Noor General Store");

    const categories = await ask(alice.accessToken, { question: "revenue_by_category" });
    expect(categories.result!.structuredContent!.rows).toHaveLength(9);

    const cities = await ask(alice.accessToken, { question: "revenue_by_city" });
    expect(cities.result!.structuredContent!.rows[0]!.city).toBe("Lahore");

    const activity = await ask(alice.accessToken, { question: "customer_activity", limit: 50 });
    expect(activity.result!.structuredContent!.rows).toHaveLength(24);

    const neverSold = await ask(alice.accessToken, { question: "products_never_sold" });
    expect(neverSold.result!.structuredContent!.rows).toEqual([]);

    // Tea and cooking oil went up 8% on 1 July: 6 products sold at two prices.
    const prices = await ask(alice.accessToken, { question: "price_changes" });
    const tea = prices.result!.structuredContent!.rows.find((r) => r.product === "Danedar Black Tea 950g");
    expect(tea).toMatchObject({ lowest_price_paid: 1650, highest_price_paid: 1782, list_price_today: 1782 });

    const lapsed = await ask(alice.accessToken, { question: "lapsed_customers" });
    expect(lapsed.result!.structuredContent!.rows.map((r) => r.customer)).toContain("Canal View Store");
  });

  it("refuses a question that isn't on the list, and names the ones that are", async () => {
    const response = await ask(alice.accessToken, { question: "everything_about_everyone" });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("monthly_revenue");
  });

  it("refuses SQL, or any field it doesn't know, instead of ignoring it", async () => {
    const response = await ask(alice.accessToken, { question: "monthly_revenue", sql: "DROP TABLE orders" });
    expect(response.result?.isError).toBe(true);
    // And nothing happened to the data.
    const check = await ask(alice.accessToken, { question: "average_order_value" });
    expect(check.result!.structuredContent!.rows[0]!.orders).toBe(DEMO_ORDERS);
  });

  it("refuses a period that ends before it starts, saying how to fix it", async () => {
    const response = await ask(alice.accessToken, { question: "monthly_revenue", from: "2026-08-01", to: "2026-07-01" });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("Swap the dates");
  });
});

describe("describe_schema", () => {
  it("shows every key with the company in it, and the caller's own row counts", async () => {
    const response = await callTool<Schema>("describe_schema", {}, alice.accessToken);
    expect(response.result?.isError).toBeFalsy();
    const tables = response.result!.structuredContent!.tables;
    expect(tables.map((t) => t.table)).toEqual(["categories", "customers", "products", "orders", "order_items", "staging.flat_sales"]);

    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(items.rowsForYourCompany).toBe(1082);
    // Every foreign key starts with org_id, so no row can point at another company's row.
    for (const table of tables) {
      for (const fk of table.foreignKeys) expect(fk.columns[0], `${table.table} ${fk.references}`).toBe("org_id");
    }
    expect(tables.find((t) => t.table === "customers")!.unique).toContainEqual(["org_id", "email"]);
  });
});

describe("compare_designs", () => {
  it("shows the flat sheet losing the revenue of the rows with lists in a cell", async () => {
    const response = await callTool<Comparison>("compare_designs", { comparison: "total_revenue" }, alice.accessToken);
    const result = response.result!.structuredContent!;
    expect(result.normalized[0]!.revenue).toBe(DEMO_REVENUE);
    expect(Number(result.flat[0]!.revenue)).toBeLessThan(DEMO_REVENUE);
    expect(result.flat[0]!.unreadable_rows).toBe(5);
    expect(result.explanation).toContain("First normal form");
  });

  it("shows the customer with two cities and the one with two emails", async () => {
    const response = await callTool<Comparison>("compare_designs", { comparison: "customer_details" }, alice.accessToken);
    const result = response.result!.structuredContent!;
    const margalla = result.flat.find((r) => r.customer === "Margalla Mart")!;
    expect(margalla.cities).toBe("Islamabad / Rawalpindi");
    expect(result.normalized.find((r) => r.customer === "Margalla Mart")!.city).toBe("Islamabad");
    expect(result.flat.find((r) => r.customer === "Al-Noor General Store")!.emails).toContain("exmaple");
  });

  it("refuses a comparison that isn't on the list", async () => {
    const response = await callTool("compare_designs", { comparison: "drop_everything" }, alice.accessToken);
    expect(response.result?.isError).toBe(true);
  });
});

describe("tenant isolation: a company sees only its own sales", () => {
  it("gives a company with no sales empty answers, never another company's", async () => {
    const answer = await ask(bob.accessToken, { question: "average_order_value" });
    expect(answer.result!.structuredContent!.rows[0]).toMatchObject({ orders: 0, revenue: 0 });

    for (const question of ["monthly_revenue", "top_products", "top_customers", "customer_activity"]) {
      const response = await ask(bob.accessToken, { question });
      expect(response.result!.structuredContent!.rows, question).toEqual([]);
      expect(response.result!.content[0]!.text, question).not.toContain("Al-Noor");
    }

    const schema = await callTool<Schema>("describe_schema", {}, bob.accessToken);
    for (const table of schema.result!.structuredContent!.tables) expect(table.rowsForYourCompany, table.table).toBe(0);

    const comparison = await callTool<Comparison>("compare_designs", { comparison: "customer_details" }, bob.accessToken);
    expect(comparison.result!.structuredContent!.flat).toEqual([]);
  });

  it("follows the company in the token: the same person sees each company's data only through that company's connection", async () => {
    const carolUser = newUser("Carol");
    const carolPersonal = await connect(carolUser);
    await addMember(carolPersonal.claims.sub as string, alice.claims.org_id as string, "member");
    const carolInAlices = await connect(carolUser, { signUp: false, chooseCompany: alice.claims.org_id as string });

    const inAlices = await ask(carolInAlices.accessToken, { question: "average_order_value" });
    expect(inAlices.result!.structuredContent!.rows[0]!.orders).toBe(DEMO_ORDERS);
    const inOwn = await ask(carolPersonal.accessToken, { question: "average_order_value" });
    expect(inOwn.result!.structuredContent!.rows[0]!.orders).toBe(0);
  }, 60_000);

  it("keeps 20 overlapping calls from two companies apart (nothing kept in memory between requests)", async () => {
    const callers = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? alice : bob));
    // In waves of 5 overlapping calls, both companies in every wave. Firing
    // all 20 at once opens 20 new connections to Neon in the same instant,
    // and WSL's DNS resolver drops some of those lookups ("Temporary failure
    // in name resolution"): a flaky test about the laptop, not the server.
    // In production each call is its own request, and step 6's Hyperdrive
    // keeps the connections to Neon open, so there is no such burst.
    const responses: Awaited<ReturnType<typeof ask>>[] = [];
    for (let i = 0; i < callers.length; i += 5) {
      const wave = callers.slice(i, i + 5);
      responses.push(...(await Promise.all(wave.map((c) => ask(c.accessToken, { question: "average_order_value" })))));
    }
    responses.forEach((response, i) => {
      const expected = callers[i] === alice ? DEMO_ORDERS : 0;
      expect(response.result?.isError, `call ${i}: ${response.result?.content[0]?.text}`).toBeFalsy();
      expect(response.result!.structuredContent!.rows[0]!.orders).toBe(expected);
    });
  }, 90_000);

  it("is enforced by the database too: a row can't point at another company's row", async () => {
    const aliceOrg = alice.claims.org_id as string;
    const bobOrg = bob.claims.org_id as string;
    await expect(
      // As the owner (which skips row-level security on Neon), to reach the
      // foreign key; the connector's own limits are tested in test/matrix.test.ts.
      withDb(async (db) => {
        await db.query("BEGIN");
        try {
          const bobsCustomer = await db.query<{ customer_id: string }>(
            "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob Shop', 'bob@shop.example', 'Quetta') RETURNING customer_id",
            [bobOrg],
          );
          // An order in Alice's company naming Bob's customer.
          await db.query("INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'X-1', $2, '2026-12-01')", [
            aliceOrg,
            bobsCustomer.rows[0]!.customer_id,
          ]);
        } finally {
          await db.query("ROLLBACK");
        }
      }, env.OWNER_DATABASE_URL),
    ).rejects.toThrow(/foreign key constraint/);
  });
});
