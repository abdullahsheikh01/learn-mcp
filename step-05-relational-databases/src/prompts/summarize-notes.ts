import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LIMITS } from "../notes/store";

/**
 * summarize_notes: a prompt, the user-controlled primitive. The user picks it
 * (usually from a slash menu), fills in the arguments, and the messages below
 * start the conversation.
 *
 * A prompt only BUILDS messages: it reads no notes and changes nothing. The
 * model then gets the data itself with the notes tools, so the prompt stays
 * small and always works on the latest notes.
 */

// Prompt arguments are always strings in MCP, so no numbers or enums here.
// "account" plays the role of the step's "tag": notes are grouped by account.
// No .min(1): some clients' prompt forms send "" for an optional field left
// blank, and that must mean "all accounts", not an error. The handler treats a
// blank value as no account.
const argsSchema = z.object({
  account: z
    .string()
    .max(LIMITS.account)
    .optional()
    .describe('Only summarize notes for this customer account, e.g. "Karachi Foods". Leave empty for all accounts.'),
});

function buildInstructions(account: string | undefined): string {
  const scope = account
    ? `for the customer account "${account}" (match the note's account without caring about upper or lower case)`
    : "for all customer accounts";
  return [
    `Summarize this week's Stockroom account notes ${scope}.`,
    "",
    "1. Call list_notes and keep calling it with the returned cursor until there is no cursor, so no note is missed.",
    "2. Keep only notes created in the last 7 days (use each note's createdAt)" + (account ? " for that account." : "."),
    "3. Read each kept note's body with get_note, or from an attached note:// resource if I attached it.",
    "4. Write the summary grouped by account: key contacts, decisions, open follow-ups and any risks. End with the ids of the notes you used.",
    "",
    "If no notes match, say so plainly. Use only what the notes say; never invent a note or a detail.",
  ].join("\n");
}

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize this week's account notes",
      description:
        "Summarize the last 7 days of Stockroom's account notes, for every account or for one account you name.",
      argsSchema,
    },
    (args) => {
      // Blank or only spaces counts as "no account".
      const account = args.account?.trim() || undefined;
      return {
        description: account ? `Weekly notes summary for ${account}` : "Weekly notes summary for all accounts",
        messages: [{ role: "user" as const, content: { type: "text" as const, text: buildInstructions(account) } }],
      };
    },
  );
}
