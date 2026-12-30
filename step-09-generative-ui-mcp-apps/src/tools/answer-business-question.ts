import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { answerQuestion, QUESTION_NAMES, questionCatalog } from "../sales/questions";
import { toolError, withErrorHandling } from "./errors";
import { DATA_NOTE, rowsAsText } from "./format";

// When the model gives no dates, ask for all of them. Postgres compares dates,
// so these bounds include every order.
const EARLIEST = "1900-01-01";
const LATEST = "9999-12-31";

const dateSchema = (which: string) =>
  z.iso
    .date({ error: `must be a date written YYYY-MM-DD, like 2026-07-01.` })
    .optional()
    .describe(`${which} day of the period, YYYY-MM-DD, inclusive. Leave out for no ${which === "First" ? "start" : "end"} limit.`);

// The model chooses a question by NAME. There is no field for SQL, table or
// company, and strict() refuses any extra field instead of ignoring it.
const inputSchema = z
  .object({
    question: z.enum(QUESTION_NAMES, {
      error: `must be one of: ${QUESTION_NAMES.join(", ")}. Pick the closest one; this tool can't run other queries.`,
    }),
    from: dateSchema("First"),
    to: dateSchema("Last"),
    limit: z
      .number()
      .int({ error: "must be a whole number from 1 to 50." })
      .min(1, { error: "must be at least 1." })
      .max(50, { error: "must be at most 50." })
      .default(10)
      .describe("How many rows for top_products, top_customers and customer_activity, 1 to 50. Defaults to 10. Ignored by the others."),
  })
  .strict();

const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  summary: z.string().describe("What the rows contain."),
  period: z.object({ from: z.string().optional(), to: z.string().optional() }).describe("The dates asked for; missing means no limit."),
  rows: z.array(rowSchema),
});

export function registerAnswerBusinessQuestion(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed business questions about the signed-in user's company's sales, optionally for a date range. " +
        "Use this whenever the user asks about revenue, best sellers, customers, categories, cities, order value, prices or " +
        "customers who stopped ordering. Pick the question that fits best; to answer a broader question, call it more than once " +
        "(for example top_customers, then lapsed_customers). It can't run any other query, and it never accepts SQL. " +
        "Amounts are in the company's currency (PKR in the demo data).\nThe questions:\n" +
        questionCatalog(),
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) =>
      withErrorHandling("answer_business_question", async () => {
        if (from && to && from > to) {
          return toolError(`The period starts (${from}) after it ends (${to}). Swap the dates, or leave one out.`);
        }
        const answer = await forTenant(ctx, (db) =>
          answerQuestion(db, question, { orgId, from: from ?? EARLIEST, to: to ?? LATEST, limit }),
        );
        const period = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
        const when = from || to ? ` from ${from ?? "the start"} to ${to ?? "the latest order"}` : "";
        const text =
          answer.rows.length > 0
            ? `${question}${when}: ${answer.summary} ${DATA_NOTE}\n${rowsAsText(answer.rows)}`
            : `${question}${when}: no rows. Either nothing matches (which is itself the answer for products_never_sold, price_changes ` +
              "and lapsed_customers), or the company has no sales data in this period. describe_schema shows how many rows the company has.";
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { question, summary: answer.summary, period, rows: answer.rows },
        };
      }),
  );
}
