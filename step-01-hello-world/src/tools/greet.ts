import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Tight schema: required, trimmed, and length-limited so the model can't send
// an empty name or a wall of text.
const inputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Ayesha\"."),
});

const outputSchema = z.object({
  greeting: z.string().describe("The greeting text."),
});

export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for a person by name. Use this when the user asks you to greet or say hello to someone.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true, // changes nothing
        idempotentHint: true, // same name, same answer
        openWorldHint: false, // talks to no outside system
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );
}
