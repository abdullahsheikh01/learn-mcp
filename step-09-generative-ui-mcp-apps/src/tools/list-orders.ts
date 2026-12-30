import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { WIDGET_URI } from "../widgets";
import { listOrders, type OrderCursor } from "../sales/orders";
import { toolError, withErrorHandling } from "./errors";
import { DATA_NOTE, rowsAsText } from "./format";

const EARLIEST = "1900-01-01";
const LATEST = "9999-12-31";

const dateField = (which: "First" | "Last") =>
  z.iso
    .date({ error: "must be a date written YYYY-MM-DD, like 2026-07-01." })
    .optional()
    .describe(`${which} day to include, YYYY-MM-DD. Leave out for no ${which === "First" ? "start" : "end"} limit.`);

const nameFilter = (what: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `leave ${what} out instead of sending an empty value.` })
    .max(100, { error: "must be at most 100 characters." })
    .optional();

const inputSchema = z
  .object({
    from: dateField("First"),
    to: dateField("Last"),
    customer: nameFilter("customer").describe("Part of a customer's name, like 'noor'. Not case sensitive."),
    product: nameFilter("product").describe("Part of a product's name, like 'tea'. Keeps orders with at least one such line."),
    limit: z
      .number()
      .int({ error: "must be a whole number from 1 to 50." })
      .min(1, { error: "must be at least 1." })
      .max(50, { error: "must be at most 50." })
      .default(10)
      .describe("Orders per page, 1 to 50. Defaults to 10."),
    cursor: z
      .string()
      .max(200, { error: "is not a cursor from a previous list_orders result." })
      .optional()
      .describe("The next_cursor from the previous page, to get the page after it. Leave out for the first page."),
  })
  .strict();

const outputSchema = z.object({
  orders: z.array(
    z.object({
      order_no: z.string(),
      order_date: z.string(),
      customer: z.string(),
      city: z.string(),
      lines: z.number().int(),
      units: z.number().int(),
      total: z.number(),
    }),
  ),
  next_cursor: z.string().nullable().describe("Pass as cursor to get the next page; null when this is the last page."),
});

/** The cursor is opaque to the model: base64url of {d, i}. It holds no company and grants nothing; the company still comes from the token. */
export function encodeCursor(cursor: OrderCursor): string {
  return btoa(JSON.stringify({ d: cursor.date, i: cursor.id })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(text: string): OrderCursor | null {
  try {
    const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const value: unknown = JSON.parse(atob(base64));
    const parsed = z.object({ d: z.iso.date(), i: z.string().regex(/^\d{1,18}$/) }).strict().safeParse(value);
    return parsed.success ? { date: parsed.data.d, id: parsed.data.i } : null;
  } catch {
    return null;
  }
}

export function registerListOrders(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in user's company's orders, newest first, one page at a time: order number, date, customer, number of lines, " +
        "units and total. Filter by date range, by customer name or by product name. " +
        "Shows the orders in an on-screen table. If the user can see that table, don't repeat the orders in your reply: answer with one short line. " +
        "If no table appears for the user, list the orders in your reply. " +
        "Use this when the user asks to see, find or browse orders (for example 'orders from Al-Noor in July' or 'orders with tea'). " +
        "It returns at most 50 orders per call: when next_cursor is not null there are more, so pass it back as cursor. " +
        "For totals and rankings use get_sales_summary instead of paging through every order.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGET_URI.ordersTable } },
    },
    async ({ from, to, customer, product, limit, cursor }) =>
      withErrorHandling("list_orders", async () => {
        if (from && to && from > to) return toolError(`The period starts (${from}) after it ends (${to}). Swap the dates, or leave one out.`);
        const after = cursor === undefined ? null : decodeCursor(cursor);
        if (cursor !== undefined && !after) {
          return toolError("That cursor is not valid. Use the next_cursor from the previous list_orders result exactly as given, or leave cursor out to start again.");
        }
        const page = await forTenant(ctx, (db) =>
          listOrders(db, { orgId, from: from ?? EARLIEST, to: to ?? LATEST, customer: customer ?? null, product: product ?? null, limit, after }),
        );
        const next_cursor = page.next ? encodeCursor(page.next) : null;
        const text =
          page.orders.length === 0
            ? "No orders match. Try fewer filters or a wider date range."
            : `${page.orders.length} order(s), newest first${next_cursor ? `; more follow: pass next_cursor "${next_cursor}" as cursor` : "; that is all of them"}. ${DATA_NOTE} If the user sees these orders in an on-screen table, don't repeat them in your reply; give one short line. If they see no table, show the orders in your reply.\n` +
              rowsAsText(page.orders);
        return { content: [{ type: "text" as const, text }], structuredContent: { orders: page.orders, next_cursor } };
      }),
  );
}
