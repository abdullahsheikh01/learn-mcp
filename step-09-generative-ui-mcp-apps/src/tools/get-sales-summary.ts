import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { WIDGET_URI } from "../widgets";
import { answerQuestion, type QuestionName } from "../sales/questions";
import { toolError, withErrorHandling } from "./errors";
import { DATA_NOTE, rowsAsText } from "./format";

const EARLIEST = "1900-01-01";
const LATEST = "9999-12-31";

// Reuses step 5's reviewed queries: each grouping is one of the ten questions.
const QUESTION_FOR = { month: "monthly_revenue", product: "top_products", customer: "top_customers" } as const satisfies Record<string, QuestionName>;
const GROUPS = ["month", "product", "customer"] as const;

const dateField = (which: "First" | "Last") =>
  z.iso
    .date({ error: "must be a date written YYYY-MM-DD, like 2026-07-01." })
    .optional()
    .describe(`${which} day of the period, YYYY-MM-DD, inclusive. Leave out for no ${which === "First" ? "start" : "end"} limit.`);

const inputSchema = z
  .object({
    group_by: z.enum(GROUPS, { error: `must be one of: ${GROUPS.join(", ")}.` }).describe("How to group the totals: by month, by product (best sellers) or by customer (biggest spenders)."),
    from: dateField("First"),
    to: dateField("Last"),
    limit: z
      .number()
      .int({ error: "must be a whole number from 1 to 50." })
      .min(1, { error: "must be at least 1." })
      .max(50, { error: "must be at most 50." })
      .default(10)
      .describe("How many products or customers, 1 to 50. Defaults to 10. Ignored when grouping by month."),
  })
  .strict();

const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

const outputSchema = z.object({
  group_by: z.enum(GROUPS),
  totals: z.object({ orders: z.number(), revenue: z.number(), average_order_value: z.number() }).describe("For the whole period, not just the rows shown."),
  rows: z.array(rowSchema),
});

export function registerGetSalesSummary(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Summarize the signed-in user's company's sales for a period, grouped by month, by product or by customer, with the period's overall totals " +
        "(orders, revenue, average order value). Revenue is in the company's currency (PKR in the demo data). " +
        "Shows the totals as an on-screen bar chart. " +
        "Use this for 'how are sales going', 'chart my sales', 'best sellers' or 'biggest customers'. To look at individual orders, use list_orders.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGET_URI.salesChart } },
    },
    async ({ group_by, from, to, limit }) =>
      withErrorHandling("get_sales_summary", async () => {
        if (from && to && from > to) return toolError(`The period starts (${from}) after it ends (${to}). Swap the dates, or leave one out.`);
        const params = { orgId, from: from ?? EARLIEST, to: to ?? LATEST, limit };
        // One transaction for both reads, so the totals and the rows agree.
        const { grouped, overall } = await forTenant(ctx, async (db) => ({
          grouped: await answerQuestion(db, QUESTION_FOR[group_by], params),
          overall: await answerQuestion(db, "average_order_value", params),
        }));
        const o = overall.rows[0] ?? {};
        const totals = { orders: Number(o.orders ?? 0), revenue: Number(o.revenue ?? 0), average_order_value: Number(o.average_order_value ?? 0) };
        const text =
          `${totals.orders} order(s), revenue ${totals.revenue}, average order ${totals.average_order_value}. By ${group_by}: ${grouped.summary} ${DATA_NOTE}\n` +
          (grouped.rows.length > 0 ? rowsAsText(grouped.rows) : "No sales in this period.");
        return { content: [{ type: "text" as const, text }], structuredContent: { group_by, totals, rows: grouped.rows } };
      }),
  );
}
