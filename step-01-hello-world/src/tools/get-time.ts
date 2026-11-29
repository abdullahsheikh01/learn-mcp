import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Defaults to \"UTC\".",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA time zone used."),
  local: z.string().describe("The current date and time in that zone, human-readable."),
  utcOffset: z.string().describe("The zone's offset from UTC right now, for example \"GMT+05:00\"."),
  iso: z.string().describe("The same instant in UTC, as an ISO 8601 timestamp."),
});

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in a given IANA time zone (UTC if none is given). Use this whenever the user asks what time or date it is, here or somewhere else. Pass the user's time zone if you know it.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: false, // the answer changes every second
        openWorldHint: false,
      },
    },
    async ({ timezone = "UTC" }) => {
      const now = new Date();

      // Intl throws a RangeError for an unknown zone. Return a clear,
      // recoverable error the model can fix, instead of an opaque failure.
      let local: string;
      let utcOffset: string;
      try {
        local = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
        utcOffset =
          new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" })
            .formatToParts(now)
            .find((part) => part.type === "timeZoneName")?.value ?? "GMT";
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timezone}" is not a valid IANA time zone. Use a name like "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
        };
      }

      const result = { timezone, local, utcOffset, iso: now.toISOString() };
      return {
        content: [{ type: "text", text: `It is ${local} in ${timezone} (${utcOffset}).` }],
        structuredContent: result,
      };
    },
  );
}
