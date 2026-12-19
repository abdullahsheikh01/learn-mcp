import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { COMPARISON_NAMES, comparisonCatalog, compareDesigns } from "../sales/compare";
import { withErrorHandling } from "./errors";
import { DATA_NOTE, rowsAsText } from "./format";

const inputSchema = z
  .object({
    comparison: z.enum(COMPARISON_NAMES, {
      error: `must be one of: ${COMPARISON_NAMES.join(", ")}.`,
    }),
  })
  .strict();

const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

const outputSchema = z.object({
  comparison: z.enum(COMPARISON_NAMES),
  summary: z.string(),
  flat: z.array(rowSchema).describe("The answer from the old spreadsheet, staging.flat_sales."),
  normalized: z.array(rowSchema).describe("The answer from the normalized tables."),
  differences: z.array(z.string()).describe("What differs between the two answers."),
  explanation: z.string().describe("Which anomaly this shows, and how the normalized design avoids it."),
});

export function registerCompareDesigns(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized design",
      description:
        "Ask the same question of the company's old flat sales spreadsheet and of the normalized tables, and report the differences " +
        "and the anomaly behind them (update, insert or delete anomalies, a list in one cell, a price that changed). " +
        "Use this when the user asks why the spreadsheet gives wrong or inconsistent answers (for example a customer with two cities " +
        "or two emails, or totals that don't add up), or why normalization matters. For ordinary sales questions, use " +
        "answer_business_question instead.\nThe comparisons:\n" +
        comparisonCatalog(),
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ comparison }) =>
      withErrorHandling("compare_designs", async () => {
        const result = await forTenant(ctx, (db) => compareDesigns(db, comparison, orgId));
        const text =
          `${comparison}: ${result.summary} ${DATA_NOTE}\n` +
          `Differences:\n${result.differences.map((d) => `- ${d}`).join("\n")}\n` +
          `Why: ${result.explanation}\n` +
          `Flat sheet:\n${rowsAsText(result.flat, 10) || "- (no rows)"}\n` +
          `Normalized:\n${rowsAsText(result.normalized, 10) || "- (no rows)"}`;
        return { content: [{ type: "text" as const, text }], structuredContent: result };
      }),
  );
}
