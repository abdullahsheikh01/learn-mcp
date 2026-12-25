import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { embedderFor } from "../search/embeddings";
import { fuse } from "../search/hybrid";
import { nearestProducts, productsByWords, thresholdFor } from "../search/search";
import type { TenantContext } from "../tenant/context";
import { toolError, withErrorHandling } from "./errors";
import { DATA_NOTE } from "./format";

const inputSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(3, { error: "must be a few words, at least 3 characters." })
      .max(300, { error: "must be at most 300 characters." })
      .describe("What the user is looking for, in their own words (for example 'something for a cold morning' or 'for frying'). Not a product code."),
    limit: z
      .number()
      .int({ error: "must be a whole number from 1 to 10." })
      .min(1, { error: "must be at least 1." })
      .max(10, { error: "must be at most 10." })
      .default(5)
      .describe("How many products to return, 1 to 10. Defaults to 5."),
  })
  .strict();

const outputSchema = z.object({
  products: z.array(
    z.object({
      name: z.string(),
      category: z.string(),
      list_price: z.number(),
      description: z.string(),
      similarity: z.number().describe("By meaning, 0 to 1; 1 for a match on the name's words."),
      matched_by: z.enum(["meaning", "words", "both"]).describe("Whether the description, the name's words, or both matched."),
    }),
  ),
});

export function registerFindProducts(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find the signed-in user's company's products from a description of what they are for, by meaning, not by exact words " +
        "(for example 'something for a cold morning' finds tea). Returns name, category, list price and description. " +
        "Use this when the user describes a need rather than a product name; to find orders that contain a product, use list_orders with its name. " +
        "Name the products you recommend exactly as returned. If none is returned, say the catalog has nothing close; do not invent a product. " +
        "Names, sizes and codes (like '950g' or '5L') are matched by their words as well, so they work here too.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ description, limit }) =>
      withErrorHandling("find_products", async () => {
        const embedder = embedderFor(env);
        let vector: number[];
        try {
          [vector] = (await embedder.embed([description])) as [number[]];
        } catch (error) {
          console.error(JSON.stringify({ event: "embed_error", tool: "find_products", error: error instanceof Error ? error.message : String(error) }));
          return toolError("Search by meaning is unavailable right now. Try again in a moment; if it keeps failing, tell the user the product search is down.");
        }
        const found = await forTenant(ctx, async (db) => ({
          byMeaning: await nearestProducts(db, { orgId, vector, model: embedder.model, limit }),
          byWords: await productsByWords(db, { orgId, text: description, limit }),
        }));
        const threshold = thresholdFor(embedder.model);
        // Meaning must clear the threshold; an exact word match needs no threshold. Then both lists are merged.
        const products = fuse(
          found.byMeaning.filter((p) => p.similarity >= threshold),
          found.byWords,
        ).slice(0, limit);
        const text =
          products.length === 0
            ? "No product in the catalog is close enough to that description. Say so; do not invent one."
            : `${products.length} product(s), best match first. ${DATA_NOTE}\n` +
              products.map((p) => `- ${p.name} (${p.category}, ${p.list_price}): ${p.description} [similarity ${p.similarity}]`).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { products } };
      }),
  );
}
