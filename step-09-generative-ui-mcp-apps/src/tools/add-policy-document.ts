import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { replaceDocument } from "../search/documents";
import { embedderFor } from "../search/embeddings";
import { documentTitle, MAX_DOCUMENT_CHARACTERS, MAX_PASSAGES, splitRules } from "../search/passages";
import type { TenantContext } from "../tenant/context";
import { requireAdmin, toolError, withErrorHandling } from "./errors";

const inputSchema = z
  .object({
    document: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,60}\.md$/, { error: "must be a lowercase file name ending in .md, like returns.md or credit-terms.md." })
      .describe("The document's file name, like returns.md. It is what citations show. An existing name is replaced by the new version."),
    content: z
      .string()
      .min(1, { error: "must not be empty." })
      .describe(
        "The whole document as text: a '# Title' line, then one numbered rule per line ('1. Rule text.'). " +
          `At most ${MAX_DOCUMENT_CHARACTERS} characters and ${MAX_PASSAGES} rules.`,
      ),
  })
  .strict();

const outputSchema = z.object({
  document: z.string(),
  title: z.string(),
  passages: z.number().int().describe("How many rules were stored."),
  replaced: z.boolean().describe("True when an earlier version of this document was replaced."),
});

export function registerAddPolicyDocument(server: McpServer, ctx: TenantContext): void {
  const { orgId, userId } = ctx;
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add a policy document to the signed-in admin's company, or replace the earlier version of the same file name. " +
        "Use this when an admin asks to add or update a policy. Only company admins may use it; members get a 403-style error. " +
        "The text is split into one passage per numbered rule, each embedded so search_sales_policy can find it and cite its line. " +
        "Replacing removes every rule of the old version, so say which document will be replaced, and only call this when the admin clearly asks. " +
        "The document must be a '# Title' line followed by numbered rules, one per line.",
      inputSchema,
      outputSchema,
      // It writes, and an existing document of the same name is overwritten: destructive. Sending the same text again gives the same result: idempotent.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document, content }) =>
      withErrorHandling("add_policy_document", async () => {
        const refused = requireAdmin(ctx.role, "add or replace policy documents");
        if (refused) return refused;

        if (content.length > MAX_DOCUMENT_CHARACTERS) {
          return toolError(`The document is ${content.length} characters; the limit is ${MAX_DOCUMENT_CHARACTERS}. Split it into several documents and add each one separately.`);
        }
        const passages = splitRules(content);
        if (passages.length === 0) {
          return toolError("No rules found. Write one numbered rule per line, like '1. Unopened items can be returned within 14 days.', under a '# Title' line, and try again.");
        }
        if (passages.length > MAX_PASSAGES) {
          return toolError(`The document has ${passages.length} rules; the limit is ${MAX_PASSAGES}. Split it into several documents and add each one separately.`);
        }

        // Embed BEFORE opening the transaction, so a slow or failing model call holds no connection.
        const embedder = embedderFor(env);
        let vectors: number[][];
        try {
          vectors = await embedder.embed(passages.map((p) => p.content));
        } catch (error) {
          console.error(JSON.stringify({ event: "embed_error", tool: "add_policy_document", error: error instanceof Error ? error.message : String(error) }));
          return toolError("The document was NOT saved: the embeddings service is unavailable right now. Nothing changed; try again in a moment.");
        }

        const title = documentTitle(content, document);
        const { replaced } = await forTenant(ctx, (db) =>
          replaceDocument(db, { orgId, userId, documentId: document, title, passages, vectors, model: embedder.model }),
        );
        return {
          content: [
            {
              type: "text" as const,
              text: `${replaced ? "Replaced" : "Added"} ${document} ("${title}") with ${passages.length} rule(s). search_sales_policy can find them now.`,
            },
          ],
          structuredContent: { document, title, passages: passages.length, replaced },
        };
      }),
  );
}
