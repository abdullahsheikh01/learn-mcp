import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CallerContext } from "../tenant/context";
import { requireAdmin, toolError, withErrorHandling } from "./errors";

// People are named by email address, never by a user or company ID: the
// company is the caller's own, from their token.
const email = z.email({ error: "must be a valid email address." }).max(254).describe("The person's email address.");

const inviteInput = z.object({ email, role: z.enum(["member", "admin"]).default("member").describe("The role to give them. Defaults to member.") }).strict();
const removeInput = z.object({ email }).strict();

export function registerMemberTools(server: McpServer, caller: CallerContext): void {
  const { tenant, company } = caller;

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Use this when an admin asks to invite or add someone to their company. Invite a person, by email address, to join the signed-in admin's company. Only company admins may use this; members get a 403-style error. " +
        "The server sends no email: the result holds an invitation link, which the admin must pass to that person. " +
        "They open it, sign in with that same email address and accept. Inviting the same address again renews the invitation.",
      inputSchema: inviteInput,
      outputSchema: z.object({ email: z.string(), role: z.enum(["member", "admin"]), accept_url: z.string(), expires_at: z.string() }),
      // Creates a record, never deletes; the same call again renews the same invitation.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email: address, role }) =>
      withErrorHandling("invite_member", async () => {
        const refused = requireAdmin(tenant.role, "invite people");
        if (refused) return refused;
        const result = await company.invite(address, role);
        if (!result.ok) return toolError(result.reason);
        const accept_url = `${new URL(env.BETTER_AUTH_URL).origin}/accept-invitation?id=${encodeURIComponent(result.invitationId)}`;
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Invited ${result.email} as ${result.role}, valid until ${result.expiresAt}. No email was sent: give them this link, and they must sign in with ${result.email} to accept it:\n${accept_url}`,
            },
          ],
          structuredContent: { email: result.email, role: result.role, accept_url, expires_at: result.expiresAt },
        };
      }),
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person, by email address, from the signed-in admin's company. Only company admins may use this; members get a 403-style error. " +
        "They lose access on their next call. You cannot remove yourself or the company's last admin. " +
        "Use this only when the user clearly asks to remove that person, and say who will be removed before you call it.",
      inputSchema: removeInput,
      outputSchema: z.object({ removed: z.string() }),
      // Removes access: destructive. Removing someone already gone is an error, not a second removal.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ email: address }) =>
      withErrorHandling("remove_member", async () => {
        const refused = requireAdmin(tenant.role, "remove people");
        if (refused) return refused;
        const result = await company.remove(address);
        if (!result.ok) return toolError(result.reason);
        return { content: [{ type: "text" as const, text: `Removed ${result.email} from the company. Their access ends on their next call.` }], structuredContent: { removed: result.email } };
      }),
  );
}
