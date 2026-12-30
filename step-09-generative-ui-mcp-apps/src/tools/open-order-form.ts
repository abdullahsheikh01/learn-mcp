import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { orderChoices } from "../sales/orders";
import { WIDGET_URI } from "../widgets";
import { withErrorHandling } from "./errors";

const outputSchema = z.object({
  customers: z.array(z.object({ name: z.string(), email: z.string() })),
  products: z.array(z.object({ name: z.string(), list_price: z.number() })),
});

export function registerOpenOrderForm(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show an on-screen form where the user picks a customer, products and quantities and records a new order themselves. " +
        "Use this when the user wants to create or place an order but hasn't given all the details (for example 'I want to add an order'). " +
        "It saves nothing by itself. When the user already gave the customer, products and quantities, use create_order instead.",
      inputSchema: z.object({}).strict(),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGET_URI.orderForm } },
    },
    async () =>
      withErrorHandling("open_order_form", async () => {
        const choices = await forTenant(ctx, (db) => orderChoices(db, orgId));
        const text =
          `Order form with ${choices.customers.length} customer(s) and ${choices.products.length} product(s). Nothing is saved until the form is submitted. ` +
          "If no form appears, ask the user for the customer's email, the products and the quantities, then call create_order.";
        return { content: [{ type: "text" as const, text }], structuredContent: choices };
      }),
  );
}
