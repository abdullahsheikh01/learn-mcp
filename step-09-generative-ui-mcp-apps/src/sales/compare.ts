import type { Client } from "pg";
import type { Row } from "./questions";

/**
 * compare_designs: the same question asked of the old flat spreadsheet
 * (staging.flat_sales) and of the normalized tables, side by side, so the
 * model can show what the flat design gets wrong and why.
 *
 * Like the business questions, every query is fixed and takes only the
 * company ($1), from the verified token. The model picks a comparison by name.
 */

// A flat row can be read as one number only when the cell holds one number.
// The phone orders that list several products ("380, 1350") can't.
const READABLE = `(unit_price ~ '^[0-9]+(\\.[0-9]+)?$' AND quantity ~ '^[0-9]+$')`;

interface ComparisonDefinition {
  summary: string;
  flatSql: string;
  normalizedSql: string;
  /** Plain-language differences, worked out from the two results. */
  differences: (flat: Row[], normalized: Row[]) => string[];
  /** Which anomaly this shows, and why the normalized design avoids it. */
  explanation: string;
}

const num = (value: unknown): number => Number(value ?? 0);

const COMPARISONS = {
  total_revenue: {
    summary: "Total revenue and order lines in each design.",
    flatSql: `
      SELECT count(*)::int                         AS rows,
             count(*) FILTER (WHERE NOT ${READABLE})::int AS unreadable_rows,
             round(coalesce(sum(CASE WHEN ${READABLE} THEN unit_price::numeric * quantity::int END), 0), 2)::float8 AS revenue
      FROM staging.flat_sales WHERE org_id = $1`,
    normalizedSql: `
      SELECT count(*)::int AS order_lines,
             round(coalesce(sum(quantity * unit_price), 0), 2)::float8 AS revenue
      FROM order_items WHERE org_id = $1`,
    differences: (flat, normalized) => {
      const f = flat[0] ?? {};
      const n = normalized[0] ?? {};
      const missing = num(n.revenue) - num(f.revenue);
      return [
        `The flat sheet has ${num(f.rows)} rows; the normalized design has ${num(n.order_lines)} order lines.`,
        `${num(f.unreadable_rows)} flat rows hold several products in one cell, so their price and quantity can't be read as numbers.`,
        `Revenue from the flat sheet is short by ${missing.toFixed(2)} (${num(f.revenue).toFixed(2)} vs ${num(n.revenue).toFixed(2)}).`,
      ];
    },
    explanation:
      "First normal form: a cell must hold one value. The flat sheet squeezes several order lines into one row on some phone orders, " +
      "so a simple SUM either fails or (as here) has to skip them. The normalized design stores one product per order_items row, " +
      "with real number types, so every line is counted.",
  },
  customer_count: {
    summary: "How many customers each design seems to have.",
    flatSql: `
      SELECT count(DISTINCT customer_name)::int                    AS distinct_names,
             count(DISTINCT customer_email)::int                   AS distinct_emails,
             count(DISTINCT (customer_name, customer_email))::int  AS distinct_name_email_pairs,
             count(DISTINCT (customer_name, customer_city))::int   AS distinct_name_city_pairs
      FROM staging.flat_sales WHERE org_id = $1`,
    normalizedSql: `SELECT count(*)::int AS customers FROM customers WHERE org_id = $1`,
    differences: (flat, normalized) => {
      const f = flat[0] ?? {};
      const n = num(normalized[0]?.customers);
      return [
        `The normalized design has ${n} customers, one row each.`,
        `The flat sheet gives ${num(f.distinct_names)} by name, ${num(f.distinct_emails)} by email, ` +
          `${num(f.distinct_name_email_pairs)} by name and email, and ${num(f.distinct_name_city_pairs)} by name and city.`,
      ];
    },
    explanation:
      "Update anomaly: the flat sheet repeats a customer's email and city on every order line, so one mistyped email or one move " +
      "makes the same customer look like two. In the normalized design the customer is one row in customers, and orders point at it.",
  },
  customer_details: {
    summary: "Customers whose email or city disagrees with itself across rows.",
    flatSql: `
      SELECT customer_name AS customer,
             string_agg(DISTINCT customer_email, ' / ') AS emails,
             string_agg(DISTINCT customer_city, ' / ')  AS cities,
             count(*)::int                               AS rows
      FROM staging.flat_sales WHERE org_id = $1
      GROUP BY customer_name
      HAVING count(DISTINCT customer_email) > 1 OR count(DISTINCT customer_city) > 1
      ORDER BY customer_name`,
    normalizedSql: `
      SELECT cu.name AS customer, cu.email, cu.city
      FROM customers AS cu
      WHERE cu.org_id = $1
        AND cu.name IN (
          SELECT customer_name FROM staging.flat_sales WHERE org_id = $1
          GROUP BY customer_name
          HAVING count(DISTINCT customer_email) > 1 OR count(DISTINCT customer_city) > 1)
      ORDER BY cu.name`,
    differences: (flat) =>
      flat.length === 0
        ? ["No customer has conflicting details in the flat sheet."]
        : flat.map(
            (r) => `${String(r.customer)} appears with emails "${String(r.emails)}" and cities "${String(r.cities)}" across ${num(r.rows)} rows.`,
          ),
    explanation:
      "3NF: a customer's email and city depend on the customer, not on the order. The flat sheet stores them on every line, " +
      "so they drift apart (a typo on one row, a move halfway through the year). The normalized design keeps one email and one city per customer.",
  },
  product_prices: {
    summary: "Products sold at different prices, and where each design keeps the price.",
    flatSql: `
      SELECT product_name AS product,
             string_agg(DISTINCT unit_price, ' / ') AS prices_on_rows,
             count(*)::int                          AS rows
      FROM staging.flat_sales
      WHERE org_id = $1 AND ${READABLE}
      GROUP BY product_name
      HAVING count(DISTINCT unit_price) > 1
      ORDER BY product_name`,
    normalizedSql: `
      SELECT p.name AS product,
             p.list_price::float8       AS list_price_today,
             min(oi.unit_price)::float8 AS lowest_price_paid,
             max(oi.unit_price)::float8 AS highest_price_paid
      FROM products AS p
      JOIN order_items AS oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.name, p.list_price
      HAVING min(oi.unit_price) <> max(oi.unit_price)
      ORDER BY p.name`,
    differences: (flat, normalized) => [
      `${flat.length} products show more than one price in the flat sheet, with nothing saying which is today's price.`,
      `The normalized design keeps today's price once in products.list_price (${normalized.length} products changed price), ` +
        "and the price actually paid on each order line in order_items.unit_price.",
    ],
    explanation:
      "Two different facts: what a product costs today (stored once, in products) and what a customer paid on a past order " +
      "(a copy kept on purpose in order_items, so old orders and last year's revenue never change when the list price does).",
  },
  revenue_by_category: {
    summary: "Revenue per category in each design.",
    flatSql: `
      SELECT product_category AS category,
             count(*)::int AS rows,
             round(sum(CASE WHEN ${READABLE} THEN unit_price::numeric * quantity::int END), 2)::float8 AS revenue
      FROM staging.flat_sales WHERE org_id = $1
      GROUP BY product_category
      ORDER BY revenue DESC NULLS LAST`,
    normalizedSql: `
      SELECT c.name AS category,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      FROM order_items AS oi
      JOIN products   AS p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE oi.org_id = $1
      GROUP BY c.name
      ORDER BY revenue DESC`,
    differences: (flat, normalized) => {
      const real = new Set(normalized.map((r) => String(r.category)));
      const odd = flat.map((r) => String(r.category)).filter((c) => !real.has(c));
      return [
        `The normalized design has ${normalized.length} categories; the flat sheet has ${flat.length} distinct category values.`,
        odd.length > 0
          ? `Flat "categories" that aren't real categories: ${odd.map((c) => `"${c}"`).join(", ")}.`
          : "Every flat category value matches a real category.",
      ];
    },
    explanation:
      "Categories are typed by hand on every flat row, so a list of categories in one cell shows up as a category of its own, " +
      "and its revenue can't be split. In the normalized design each product points at one row in categories.",
  },
} as const satisfies Record<string, ComparisonDefinition>;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export function comparisonCatalog(): string {
  return COMPARISON_NAMES.map((name) => `${name}: ${COMPARISONS[name].summary}`).join("\n");
}

export interface Comparison {
  comparison: ComparisonName;
  summary: string;
  flat: Row[];
  normalized: Row[];
  differences: string[];
  explanation: string;
}

export async function compareDesigns(db: Client, comparison: ComparisonName, orgId: string): Promise<Comparison> {
  const definition: ComparisonDefinition = COMPARISONS[comparison];
  const flat = (await db.query<Row>(definition.flatSql, [orgId])).rows;
  const normalized = (await db.query<Row>(definition.normalizedSql, [orgId])).rows;
  return {
    comparison,
    summary: definition.summary,
    flat,
    normalized,
    differences: definition.differences(flat, normalized),
    explanation: definition.explanation,
  };
}
