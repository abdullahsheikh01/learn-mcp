import type { Client } from "pg";

/**
 * The ten business questions answer_business_question can answer.
 *
 * Each one is a FIXED query that we wrote and reviewed. The model only picks a
 * question by name and, at most, a date range and a limit; those travel as
 * parameters ($2, $3, $4), never pasted into the SQL. The company is always
 * $1, and it comes from the verified token, never from the model. So there is
 * no way for the model to run its own SQL or reach another company's rows.
 *
 * Money is returned rounded to 2 decimals as a number (PKR in the demo data).
 */

/** What every question receives. orgId is the caller's company, from the token. */
export interface QuestionParams {
  orgId: string;
  /** First day of the period, YYYY-MM-DD, inclusive. */
  from: string;
  /** Last day of the period, YYYY-MM-DD, inclusive. */
  to: string;
  /** How many rows, for the "top" questions. */
  limit: number;
}

interface QuestionDefinition {
  /** One line for the model: what the answer contains. */
  summary: string;
  /** Whether the SQL uses $4 (the limit). */
  usesLimit: boolean;
  sql: string;
}

// Shared pieces: every order line with its order, for one company, inside the
// period. Every join matches org_id too, so a row can only meet rows of its
// own company.
const FROM_LINES = `
  FROM orders AS o
  JOIN order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id`;
const IN_PERIOD = `
  WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date`;

const QUESTIONS = {
  monthly_revenue: {
    summary: "Revenue and number of orders for each month in the period.",
    usesLimit: false,
    sql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int                         AS orders,
             round(sum(oi.quantity * oi.unit_price), 2)::float8      AS revenue
      ${FROM_LINES}${IN_PERIOD}
      GROUP BY 1
      ORDER BY 1`,
  },
  top_products: {
    summary: "The best-selling products by revenue, with units sold.",
    usesLimit: true,
    sql: `
      SELECT p.name AS product, c.name AS category,
             sum(oi.quantity)::int                              AS units_sold,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN products   AS p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      ${IN_PERIOD}
      GROUP BY p.name, c.name
      ORDER BY revenue DESC, product
      LIMIT $4`,
  },
  top_customers: {
    summary: "The customers who spent the most, with their city and number of orders.",
    usesLimit: true,
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int                    AS orders,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      ${IN_PERIOD}
      GROUP BY cu.name, cu.city
      ORDER BY revenue DESC, customer
      LIMIT $4`,
  },
  revenue_by_category: {
    summary: "Revenue, units and share of total revenue for each product category.",
    usesLimit: false,
    sql: `
      SELECT c.name AS category,
             sum(oi.quantity)::int                              AS units_sold,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue,
             round(100 * sum(oi.quantity * oi.unit_price) / sum(sum(oi.quantity * oi.unit_price)) OVER (), 1)::float8 AS share_percent
      ${FROM_LINES}
      JOIN products   AS p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      ${IN_PERIOD}
      GROUP BY c.name
      ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    summary: "Revenue, customers and orders for each customer city.",
    usesLimit: false,
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int                AS customers,
             count(DISTINCT o.order_id)::int                    AS orders,
             round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      ${IN_PERIOD}
      GROUP BY cu.city
      ORDER BY revenue DESC`,
  },
  average_order_value: {
    summary: "Total orders, total revenue, average order value and average lines per order.",
    usesLimit: false,
    sql: `
      SELECT count(DISTINCT o.order_id)::int                    AS orders,
             round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 AS revenue,
             round(coalesce(sum(oi.quantity * oi.unit_price) / nullif(count(DISTINCT o.order_id), 0), 0), 2)::float8 AS average_order_value,
             round(coalesce(count(*)::numeric / nullif(count(DISTINCT o.order_id), 0), 0), 2)::float8 AS average_lines_per_order
      ${FROM_LINES}${IN_PERIOD}`,
  },
  customer_activity: {
    summary: "How often each customer orders: number of orders and their first and last order dates.",
    usesLimit: true,
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(o.order_id)::int           AS orders,
             to_char(min(o.order_date), 'YYYY-MM-DD') AS first_order,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
      FROM customers AS cu
      JOIN orders AS o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
      GROUP BY cu.name, cu.city
      ORDER BY orders DESC, customer
      LIMIT $4`,
  },
  products_never_sold: {
    summary: "Products in the catalog with no sale in the period.",
    usesLimit: false,
    sql: `
      SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price
      FROM products AS p
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1
        AND NOT EXISTS (
          SELECT 1
          FROM order_items AS oi
          JOIN orders AS o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          WHERE oi.org_id = p.org_id AND oi.product_id = p.product_id
            AND o.order_date BETWEEN $2::date AND $3::date)
      ORDER BY category, product`,
  },
  price_changes: {
    summary: "Products sold at more than one price in the period: lowest and highest price paid, and today's list price.",
    usesLimit: false,
    sql: `
      SELECT p.name AS product,
             min(oi.unit_price)::float8 AS lowest_price_paid,
             max(oi.unit_price)::float8 AS highest_price_paid,
             p.list_price::float8       AS list_price_today,
             count(*)::int              AS times_sold
      ${FROM_LINES}
      JOIN products AS p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      ${IN_PERIOD}
      GROUP BY p.name, p.list_price
      HAVING min(oi.unit_price) <> max(oi.unit_price)
      ORDER BY product`,
  },
  lapsed_customers: {
    summary:
      "Customers with no order in the 60 days before the end of the period (or before their company's latest order, if that is earlier), with their last order date.",
    usesLimit: false,
    sql: `
      WITH reference AS (
        SELECT LEAST($3::date, max(order_date)) AS day FROM orders WHERE org_id = $1
      )
      SELECT cu.name AS customer, cu.city, cu.email,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
             ((SELECT day FROM reference) - max(o.order_date))::int AS days_since_last_order
      FROM customers AS cu
      LEFT JOIN orders AS o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id AND o.order_date BETWEEN $2::date AND $3::date
      WHERE cu.org_id = $1
      GROUP BY cu.name, cu.city, cu.email
      HAVING max(o.order_date) IS NULL OR max(o.order_date) < (SELECT day FROM reference) - 60
      ORDER BY last_order NULLS FIRST, customer`,
  },
} as const satisfies Record<string, QuestionDefinition>;

export type QuestionName = keyof typeof QUESTIONS;

/** The names, for the tool's enum. */
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

/** "monthly_revenue: Revenue and number of orders ...", one per line, for the tool description. */
export function questionCatalog(): string {
  return QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].summary}`).join("\n");
}

export type Row = Record<string, string | number | null>;

export interface QuestionAnswer {
  question: QuestionName;
  summary: string;
  period: { from: string; to: string };
  rows: Row[];
}

/** Runs one named question for one company. */
export async function answerQuestion(db: Client, question: QuestionName, params: QuestionParams): Promise<QuestionAnswer> {
  const definition: QuestionDefinition = QUESTIONS[question];
  const args: (string | number)[] = [params.orgId, params.from, params.to];
  if (definition.usesLimit) args.push(params.limit);
  const result = await db.query<Row>(definition.sql, args);
  return { question, summary: definition.summary, period: { from: params.from, to: params.to }, rows: result.rows };
}
