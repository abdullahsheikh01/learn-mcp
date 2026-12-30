import type { Client } from "pg";

/**
 * The queries behind list_orders and create_order.
 *
 * Every query here names the company ($1) in its WHERE clause AND runs inside
 * forTenant, so two things must both go wrong before a row leaks: the query
 * forgets org_id, and the policy is missing. The data matrix (test/matrix.ts)
 * proves the policies; test/query-check.test.ts proves the org_id filters.
 * Values always travel as parameters, never pasted into the SQL.
 */

export type OrderSummary = {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
};

export interface ListOrdersParams {
  orgId: string;
  from: string;
  to: string;
  /** Part of a customer's name, or null for any customer. */
  customer: string | null;
  /** Part of a product's name, or null for any product. */
  product: string | null;
  limit: number;
  /** Where the previous page ended, or null for the first page. */
  after: OrderCursor | null;
}

/** Newest orders first. (order_date, order_id) is unique per company, so pages never overlap or skip. */
export interface OrderCursor {
  date: string;
  id: string;
}

/** Escapes % and _ so a typed name is matched as text, not as a LIKE pattern. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export const LIST_ORDERS_SQL = `
  SELECT o.order_id::text AS order_id,
         o.order_no,
         to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         cu.name AS customer,
         cu.city,
         count(oi.product_id)::int                               AS lines,
         coalesce(sum(oi.quantity), 0)::int                      AS units,
         coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 AS total
  FROM orders AS o
  JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  LEFT JOIN order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE o.org_id = $1
    AND o.order_date BETWEEN $2::date AND $3::date
    AND ($4::text IS NULL OR cu.name ILIKE $4)
    AND ($5::text IS NULL OR EXISTS (
          SELECT 1
          FROM order_items AS f
          JOIN products AS p ON p.org_id = f.org_id AND p.product_id = f.product_id
          WHERE f.org_id = o.org_id AND f.order_id = o.order_id AND p.name ILIKE $5))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
  GROUP BY o.order_id, o.order_no, o.order_date, cu.name, cu.city
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

/** One page of orders, newest first, plus the cursor for the next page (null on the last). */
export async function listOrders(db: Client, params: ListOrdersParams): Promise<{ orders: OrderSummary[]; next: OrderCursor | null }> {
  const result = await db.query<OrderSummary & { order_id: string }>(LIST_ORDERS_SQL, [
    params.orgId,
    params.from,
    params.to,
    params.customer === null ? null : likePattern(params.customer),
    params.product === null ? null : likePattern(params.product),
    params.after?.date ?? null,
    params.after?.id ?? "0",
    // One extra row tells us whether there is a next page.
    params.limit + 1,
  ]);
  const page = result.rows.slice(0, params.limit);
  const last = page.at(-1);
  const next = result.rows.length > params.limit && last ? { date: last.order_date, id: last.order_id } : null;
  return { orders: page.map(({ order_id: _id, ...order }) => order), next };
}

export interface NewOrderLine {
  product: string;
  quantity: number;
}

export type CreateOrderResult =
  | { ok: true; order_no: string; order_date: string; customer: string; lines: { product: string; quantity: number; unit_price: number }[]; total: number }
  | { ok: false; problem: string };

/**
 * Creates an order and its lines. Run it inside forTenant: the order and every
 * line commit together, or (if anything throws) none of them do.
 *
 * Prices are COPIED from today's list price into unit_price on each line, as
 * step 5 designed, so a later price change never rewrites this order.
 */
export async function createOrder(
  db: Client,
  params: { orgId: string; customerEmail: string; orderDate: string; orderNo: string; lines: NewOrderLine[] },
): Promise<CreateOrderResult> {
  const customer = await db.query<{ customer_id: string; name: string }>(
    "SELECT customer_id::text, name FROM customers WHERE org_id = $1 AND lower(email) = lower($2)",
    [params.orgId, params.customerEmail],
  );
  const found = customer.rows[0];
  // Identical whether the email is missing or belongs to another company:
  // the row simply isn't visible (book lesson 19.10).
  if (!found) return { ok: false, problem: `No customer with the email ${params.customerEmail} in your company. Check the spelling, or ask the user which customer they mean.` };

  const names = params.lines.map((l) => l.product);
  const products = await db.query<{ product_id: string; name: string; list_price: number }>(
    "SELECT product_id::text, name, list_price::float8 FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])",
    [params.orgId, names.map((n) => n.toLowerCase())],
  );
  const byName = new Map(products.rows.map((p) => [p.name.toLowerCase(), p]));
  const missing = names.filter((n) => !byName.has(n.toLowerCase()));
  if (missing.length > 0) {
    return { ok: false, problem: `No such product in your company's catalog: ${missing.join(", ")}. Check the names, or ask the user which products they mean.` };
  }

  const order = await db.query<{ order_id: string }>(
    "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, $2, $3, $4::date) RETURNING order_id::text",
    [params.orgId, params.orderNo, found.customer_id, params.orderDate],
  );
  const orderId = order.rows[0]!.order_id;

  const lines = params.lines.map((l) => {
    const product = byName.get(l.product.toLowerCase())!;
    return { product_id: product.product_id, name: product.name, quantity: l.quantity, unit_price: product.list_price };
  });
  await db.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2::bigint, l.product_id, l.quantity, l.unit_price
     FROM unnest($3::bigint[], $4::int[], $5::numeric[]) AS l(product_id, quantity, unit_price)`,
    [params.orgId, orderId, lines.map((l) => l.product_id), lines.map((l) => l.quantity), lines.map((l) => l.unit_price)],
  );

  return {
    ok: true,
    order_no: params.orderNo,
    order_date: params.orderDate,
    customer: found.name,
    lines: lines.map((l) => ({ product: l.name, quantity: l.quantity, unit_price: l.unit_price })),
    total: Math.round(lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0) * 100) / 100,
  };
}

/** What the order form offers. Capped, so the result stays small for large companies. */
export async function orderChoices(db: Client, orgId: string): Promise<{ customers: { name: string; email: string }[]; products: { name: string; list_price: number }[] }> {
  const customers = await db.query<{ name: string; email: string }>(
    "SELECT name, email FROM customers WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  const products = await db.query<{ name: string; list_price: number }>(
    "SELECT name, list_price::float8 FROM products WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  return { customers: customers.rows, products: products.rows };
}
