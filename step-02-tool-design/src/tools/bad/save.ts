import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * ⚠️ DELIBERATELY BAD: a teaching example of how NOT to design a tool.
 *
 * This is create_note (src/tools/create-note.ts) done badly, for the
 * comparison in tool-design-comparison.md. It is NOT registered in
 * src/tools/index.ts, so the deployed server never offers it.
 *
 * Every problem below is on purpose:
 * - a vague name ("save" what? where?)
 * - no title, no description and no parameter descriptions
 * - a loose schema: one free-form `data` field of any type, an optional
 *   free-text `type`, and no required fields or length limits
 * - no annotations, so clients must assume it is destructive
 * - no output schema and a bare "ok" with no id
 * - it throws instead of returning an error the model can act on
 */
export function registerBadSave(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({
        // `any` on purpose: this tool shows what an unchecked input looks like.
        data: z.any(),
        type: z.string().optional(),
      }),
    },
    async ({ data, type }) => {
      if (!data) throw new Error("bad input");
      // A timestamp key: two calls in the same millisecond overwrite each
      // other, and get_note can't read it because it isn't a UUID.
      await kv.put(`note:${Date.now()}`, JSON.stringify({ data, type }));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
