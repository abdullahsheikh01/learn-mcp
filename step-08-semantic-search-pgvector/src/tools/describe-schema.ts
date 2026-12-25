import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { describeSchema } from "../sales/schema";
import { withErrorHandling } from "./errors";

// No input: the tables are fixed, and the company comes from the token.
// strict(): an unexpected argument (say, "sql") is refused, not silently dropped.
const inputSchema = z.object({}).strict();

const outputSchema = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      purpose: z.string(),
      rowsForYourCompany: z.number().int(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string() })),
      unique: z.array(z.array(z.string())),
      checks: z.array(z.string()),
    }),
  ),
});

export function registerDescribeSchema(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe Stockroom's sales database: each table's purpose, its columns and types, its primary key, foreign keys, " +
        "unique and check constraints, and how many rows the signed-in user's company has in it. " +
        "Use this when the user asks how the data is organized, what a table or key is for, to explain the design (normalization, " +
        "why the company is part of every key), or before answering a question you aren't sure the data can answer. " +
        "It describes structure only; to get numbers, use answer_business_question.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      withErrorHandling("describe_schema", async () => {
        const tables = await forTenant(ctx, (db) => describeSchema(db, orgId));
        const text = tables
          .map(
            (t) =>
              `${t.table} (${t.rowsForYourCompany} rows for your company): ${t.purpose}\n` +
              `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}\n` +
              `  primary key: (${t.primaryKey.join(", ")})` +
              (t.foreignKeys.length ? `\n  foreign keys: ${t.foreignKeys.map((f) => `(${f.columns.join(", ")}) ${f.references}`).join("; ")}` : "") +
              (t.unique.length ? `\n  unique: ${t.unique.map((u) => `(${u.join(", ")})`).join(", ")}` : ""),
          )
          .join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { tables } };
      }),
  );
}
