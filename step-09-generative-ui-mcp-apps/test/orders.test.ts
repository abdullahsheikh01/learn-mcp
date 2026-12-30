import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-my-company.ts";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { createOrder } from "../src/sales/orders";
import { callTool, warmUp } from "./mcp";
import { type Connection, connect, newUser } from "./oauth";

interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  lines: number;
  units: number;
  total: number;
}
interface Page {
  orders: Order[];
  next_cursor: string | null;
}
interface Summary {
  group_by: string;
  totals: { orders: number; revenue: number; average_order_value: number };
  rows: Record<string, string | number | null>[];
}
interface Created {
  order_no: string;
  customer: string;
  total: number;
  lines: { product: string; quantity: number; unit_price: number }[];
}

const DEMO_ORDERS = 426;
const DEMO_REVENUE = 6_794_357;

let alice: Connection; // her company has the demo data
let bob: Connection; // his has none
let aliceOrg: string;
let customerEmail: string;

const list = (token: string, args: Record<string, unknown> = {}) => callTool<Page>("list_orders", args, token);

beforeAll(async () => {
  await warmUp();
  alice = await connect(newUser("Alice"));
  bob = await connect(newUser("Bob"));
  aliceOrg = alice.claims.org_id as string;
  await seedCompany(env.OWNER_DATABASE_URL, aliceOrg);
  customerEmail = (
    await withDb(async (db) => {
      await db.query("SELECT set_config('app.tenant_id', $1, false)", [aliceOrg]);
      return (await db.query<{ email: string }>("SELECT email FROM customers ORDER BY name LIMIT 1")).rows[0]!.email;
    }, env.OWNER_DATABASE_URL)
  );
}, 120_000);

describe("list_orders", () => {
  it("pages through every order newest first, with no repeats and no gaps", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const response = await list(alice.accessToken, { limit: 50, ...(cursor ? { cursor } : {}) });
      expect(response.result?.isError).toBeFalsy();
      const page = response.result!.structuredContent!;
      seen.push(...page.orders.map((o) => o.order_no));
      cursor = page.next_cursor ?? undefined;
      pages++;
    } while (cursor && pages < 20);
    expect(seen).toHaveLength(DEMO_ORDERS);
    expect(new Set(seen).size).toBe(DEMO_ORDERS);
    expect(pages).toBe(Math.ceil(DEMO_ORDERS / 50));
  }, 120_000);

  it("returns small pages, newest first, with a cursor until the last page", async () => {
    const first = (await list(alice.accessToken, { limit: 3 })).result!.structuredContent!;
    expect(first.orders).toHaveLength(3);
    expect(first.next_cursor).toEqual(expect.any(String));
    const dates = first.orders.map((o) => o.order_date);
    expect([...dates].sort().reverse()).toEqual(dates);
    const last = (await list(alice.accessToken, { limit: 50, from: "2026-11-01", to: "2026-11-30" })).result!.structuredContent!;
    expect(last.orders.every((o) => o.order_date.startsWith("2026-11"))).toBe(true);
  });

  it("filters by customer name and by product name, and says so when nothing matches", async () => {
    const noor = (await list(alice.accessToken, { customer: "al-noor", limit: 50 })).result!.structuredContent!;
    expect(noor.orders.length).toBeGreaterThan(0);
    expect(noor.orders.every((o) => o.customer === "Al-Noor General Store")).toBe(true);
    const none = await list(alice.accessToken, { product: "no such product 123" });
    expect(none.result!.structuredContent!.orders).toEqual([]);
    expect(none.result!.content[0]!.text).toContain("No orders match");
    // % is text, not a wildcard
    const percent = await list(alice.accessToken, { customer: "%" });
    expect(percent.result!.structuredContent!.orders).toEqual([]);
  });

  it("refuses a bad cursor, a bad limit and an extra field with a message that says what to do", async () => {
    const bad = await list(alice.accessToken, { cursor: "not-a-cursor" });
    expect(bad.result?.isError).toBe(true);
    expect(bad.result?.content[0]?.text).toContain("next_cursor");
    expect((await list(alice.accessToken, { limit: 500 })).result?.isError).toBe(true);
    expect((await list(alice.accessToken, { org_id: "someone-else" })).result?.isError).toBe(true);
  });

  it("shows another company none of these orders, even with a cursor copied from this company", async () => {
    const cursor = (await list(alice.accessToken, { limit: 2 })).result!.structuredContent!.next_cursor!;
    const theirs = await list(bob.accessToken, { cursor });
    expect(theirs.result!.structuredContent!.orders).toEqual([]);
  });
});

describe("get_sales_summary", () => {
  it("gives totals for the whole period and 12 monthly rows that add up", async () => {
    const response = await callTool<Summary>("get_sales_summary", { group_by: "month" }, alice.accessToken);
    const summary = response.result!.structuredContent!;
    expect(summary.totals).toMatchObject({ orders: DEMO_ORDERS, revenue: DEMO_REVENUE });
    expect(summary.rows).toHaveLength(12);
    expect(Math.round(summary.rows.reduce((sum, r) => sum + Number(r.revenue), 0))).toBe(DEMO_REVENUE);
  });

  it("ranks products and customers, limited", async () => {
    const products = (await callTool<Summary>("get_sales_summary", { group_by: "product", limit: 2 }, alice.accessToken)).result!.structuredContent!;
    expect(products.rows).toHaveLength(2);
    expect(products.rows[0]!.product).toBe("Canola Oil 5L");
    const customers = (await callTool<Summary>("get_sales_summary", { group_by: "customer", limit: 1 }, alice.accessToken)).result!.structuredContent!;
    expect(customers.rows[0]!.customer).toBe("Al-Noor General Store");
  });

  it("gives an empty company zeros, and refuses a period that ends before it starts", async () => {
    const empty = (await callTool<Summary>("get_sales_summary", { group_by: "month" }, bob.accessToken)).result!.structuredContent!;
    expect(empty.totals).toEqual({ orders: 0, revenue: 0, average_order_value: 0 });
    expect((await callTool("get_sales_summary", { group_by: "month", from: "2026-08-01", to: "2026-07-01" }, alice.accessToken)).result?.isError).toBe(true);
  });
});

describe("create_order", () => {
  const order = (lines: unknown, extra: Record<string, unknown> = {}) => ({ customer_email: customerEmail, lines, ...extra });

  it("creates an order priced at today's list price, and list_orders then shows it first", async () => {
    const response = await callTool<Created>("create_order", order([{ product: "canola oil 5l", quantity: 2 }]), alice.accessToken);
    expect(response.result?.isError, response.result?.content[0]?.text).toBeFalsy();
    const created = response.result!.structuredContent!;
    expect(created.order_no).toMatch(/^MCP-[0-9A-F]{8}$/);
    expect(created.lines[0]).toMatchObject({ product: "Canola Oil 5L", quantity: 2 });
    expect(created.total).toBe(created.lines[0]!.unit_price * 2);

    const newest = (await list(alice.accessToken, { limit: 1 })).result!.structuredContent!.orders[0]!;
    expect(newest.order_no).toBe(created.order_no);
    expect(newest.units).toBe(2);
  });

  it("keeps the price an order was sold at when the list price changes later", async () => {
    const created = (await callTool<Created>("create_order", order([{ product: "Canola Oil 5L", quantity: 1 }]), alice.accessToken)).result!.structuredContent!;
    await withDb(async (db) => {
      await db.query("SELECT set_config('app.tenant_id', $1, false)", [aliceOrg]);
      await db.query("UPDATE products SET list_price = list_price * 2 WHERE name = 'Canola Oil 5L'");
    }, env.OWNER_DATABASE_URL);
    const stored = await forTenant({ orgId: aliceOrg, database: "HYPERDRIVE" }, async (db) =>
      (await db.query<{ unit_price: number }>(
        "SELECT oi.unit_price::float8 FROM order_items oi JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id WHERE o.order_no = $1",
        [created.order_no],
      )).rows[0]!.unit_price,
    );
    expect(stored).toBe(created.lines[0]!.unit_price);
  });

  it("saves the order and its lines together, or none of them", async () => {
    const before = (await list(alice.accessToken, { limit: 50 })).result!.structuredContent!.orders.length;
    // A failure after the header and lines were written: everything is undone.
    await expect(
      forTenant({ orgId: aliceOrg, database: "HYPERDRIVE" }, async (db) => {
        const result = await createOrder(db, { orgId: aliceOrg, customerEmail, orderDate: "2026-12-01", orderNo: "ROLLBACK-1", lines: [{ product: "Canola Oil 5L", quantity: 1 }] });
        expect(result.ok).toBe(true);
        throw new Error("something went wrong after the insert");
      }),
    ).rejects.toThrow("after the insert");
    const after = await forTenant({ orgId: aliceOrg, database: "HYPERDRIVE" }, async (db) => (await db.query("SELECT 1 FROM orders WHERE order_no = 'ROLLBACK-1'")).rowCount);
    expect(after).toBe(0);
    expect((await list(alice.accessToken, { limit: 50 })).result!.structuredContent!.orders).toHaveLength(before);
  });

  it("refuses bad input with a message that says how to fix it, and writes nothing", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["unknown customer", { ...order([{ product: "Canola Oil 5L", quantity: 1 }]), customer_email: "nobody@nowhere.example" }, "No customer"],
      ["unknown product", order([{ product: "Imaginary Tea", quantity: 1 }]), "Imaginary Tea"],
      ["zero quantity", order([{ product: "Canola Oil 5L", quantity: 0 }]), "at least 1"],
      ["no lines", order([]), "at least one line"],
      ["same product twice", order([{ product: "Canola Oil 5L", quantity: 1 }, { product: "canola oil 5l", quantity: 1 }]), "once"],
      ["future date", order([{ product: "Canola Oil 5L", quantity: 1 }], { order_date: "2999-01-01" }), "future"],
      ["a company id", order([{ product: "Canola Oil 5L", quantity: 1 }], { org_id: "other" }), ""],
    ];
    for (const [name, args, hint] of cases) {
      const response = await callTool("create_order", args, alice.accessToken);
      expect(response.result?.isError, name).toBe(true);
      if (hint) expect(response.result?.content[0]?.text, name).toContain(hint);
    }
  });

  it("creates the order in the signed-in company, and another company can't use this company's customer", async () => {
    const theirs = await callTool("create_order", order([{ product: "Canola Oil 5L", quantity: 1 }]), bob.accessToken);
    expect(theirs.result?.isError).toBe(true);
    expect(theirs.result?.content[0]?.text).toContain("No customer");
    expect((await list(bob.accessToken)).result!.structuredContent!.orders).toEqual([]);
  });
});
