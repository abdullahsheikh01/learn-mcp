import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { createOrder } from "../sales/orders";
import { toolError, withErrorHandling } from "./errors";

const lineSchema = z
  .object({
    product: z
      .string()
      .trim()
      .min(1, { error: "name the product, exactly as in the catalog." })
      .max(100, { error: "must be at most 100 characters." })
      .describe("The product's name, as in the catalog (not case sensitive)."),
    quantity: z
      .number()
      .int({ error: "must be a whole number of units." })
      .min(1, { error: "must be at least 1." })
      .max(10_000, { error: "must be at most 10,000." }),
  })
  .strict();

const inputSchema = z
  .object({
    customer_email: z
      .email({ error: "must be the customer's email address, like orders@shop.example." })
      .max(200, { error: "must be at most 200 characters." })
      .describe("The email of an EXISTING customer of the company. The tool can't create customers."),
    order_date: z.iso.date({ error: "must be a date written YYYY-MM-DD, like 2026-07-01." }).optional().describe("Day of the order, YYYY-MM-DD. Defaults to today (UTC)."),
    lines: z
      .array(lineSchema)
      .min(1, { error: "an order needs at least one line." })
      .max(50, { error: "an order can have at most 50 lines; split a bigger one." })
      .refine((lines) => new Set(lines.map((l) => l.product.toLowerCase())).size === lines.length, {
        error: "each product may appear once; add the quantities together.",
      }),
  })
  .strict();

const outputSchema = z.object({
  order_no: z.string(),
  order_date: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
  total: z.number(),
});

/** Today's date in UTC, YYYY-MM-DD. */
const today = () => new Date().toISOString().slice(0, 10);

export function registerCreateOrder(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for an existing customer of the signed-in user's company, with one or more product lines. " +
        "Each line is priced at the product's current list price. The order and all its lines are saved together or not at all. " +
        "Use this only when the user clearly asks to record or place an order; confirm the customer's email, the products and the quantities with them first. " +
        "Calling it twice creates two orders, so never repeat a call that succeeded. It returns the new order number.",
      inputSchema,
      outputSchema,
      // Not read-only; it adds a row but never changes or deletes one; calling it again adds another order.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer_email, order_date, lines }) =>
      withErrorHandling("create_order", async () => {
        const date = order_date ?? today();
        if (date < "2000-01-01") return toolError(`The order date ${date} is too old: use a date from 2000-01-01.`);
        if (date > today()) return toolError(`The order date ${date} is in the future. Use today (${today()}) or earlier.`);
        // Short, unique and readable: "MCP-" plus 8 random hex digits. The
        // company can change it later in its own system; it only has to be unique.
        const orderNo = `MCP-${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
        const result = await forTenant(ctx, (db) => createOrder(db, { orgId, customerEmail: customer_email, orderDate: date, orderNo, lines }));
        if (!result.ok) return toolError(result.problem);
        const { ok: _ok, ...order } = result;
        const text =
          `Created order ${order.order_no} for ${order.customer} on ${order.order_date}: ` +
          `${order.lines.map((l) => `${l.quantity} x ${l.product} at ${l.unit_price}`).join(", ")}. Total ${order.total}.`;
        return { content: [{ type: "text" as const, text }], structuredContent: order };
      }),
  );
}
