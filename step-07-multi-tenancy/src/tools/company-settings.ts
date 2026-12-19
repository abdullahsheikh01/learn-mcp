import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CURRENCIES, getSettings, settingsSchema, updateSettings } from "../company/settings";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, toolError, withErrorHandling } from "./errors";

// Both tools act on the caller's own company. Neither takes a company or user.
const getInput = z.object({}).strict();

const updateInput = z
  .object({
    currency: z.enum(CURRENCIES).optional().describe("The currency the company reports in."),
    fiscal_year_start_month: z.number().int({ error: "must be a whole number from 1 to 12." }).min(1).max(12).optional().describe("Month the fiscal year starts, 1 (January) to 12 (December)."),
    sales_threshold: z.number().min(0, { error: "must be zero or more." }).max(1_000_000_000).optional().describe("Order total above which a sale counts as large, in the company's currency."),
  })
  .strict();

const outputSchema = settingsSchema;

const describe = (s: z.infer<typeof settingsSchema>) =>
  `Currency ${s.currency}; fiscal year starts in month ${s.fiscal_year_start_month}; large-sale threshold ${s.sales_threshold}.`;

export function registerCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show the signed-in user's company's settings: reporting currency, the month its fiscal year starts, and the order total above which a sale counts as large. " +
        "Any member may read them. Use this before answering questions that depend on the company's currency or fiscal year.",
      inputSchema: getInput,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      withErrorHandling("get_company_settings", async () => {
        const settings = await getSettings(ctx);
        return { content: [{ type: "text" as const, text: describe(settings) }], structuredContent: settings };
      }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the signed-in user's company's settings: reporting currency, fiscal year start month, and large-sale threshold. " +
        "Send only the fields to change; the rest stay as they are. Only company admins may use this; members get a 403-style error. " +
        "Use this only when the user clearly asks to change a setting.",
      inputSchema: updateInput,
      outputSchema,
      // Changes stored data, but only the three settings, and sending the same values again changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (patch) =>
      withErrorHandling("update_company_settings", async () => {
        const refused = requireAdmin(ctx.role, "change company settings");
        if (refused) return refused;
        if (Object.keys(patch).length === 0) return toolError("Nothing to change. Send at least one of currency, fiscal_year_start_month or sales_threshold.");
        const settings = await updateSettings(ctx, patch);
        return { content: [{ type: "text" as const, text: `Settings saved. ${describe(settings)}` }], structuredContent: settings };
      }),
  );
}
