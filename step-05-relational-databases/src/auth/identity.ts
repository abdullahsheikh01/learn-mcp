import type { DBAdapter } from "@better-auth/core/db/adapter";
import { ORG_CLAIM } from "./auth";
import { findMembership } from "./membership";

/**
 * Who is calling, resolved once per /mcp request from the VERIFIED token and
 * the database. Tools receive this and never take a user or company ID as an
 * argument, so the model can't ask to act as someone else.
 */
export interface Identity {
  userId: string;
  /** The company chosen when the user connected, from the token. */
  orgId: string;
  /** Looked up in the member table on THIS request, never read from the token. */
  role: "admin" | "member";
  /** The AI app (OAuth client) the user connected through. */
  clientId: string;
}

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: "admin" | "member";
  joinedAt: string;
}

/** What one /mcp request knows about its caller, handed to the server factory. */
export interface CallerContext {
  identity: Identity;
  /** The caller's company's members. Tools must check the role before using it. */
  listCompanyMembers: () => Promise<CompanyMember[]>;
}

interface HasAdapter {
  // `any`: see src/auth/membership.ts; only findOne and findMany are used.
  $context: Promise<{ adapter: DBAdapter<any> }>;
}

/** The organization plugin also has "owner"; this server treats it as admin. */
function toRole(role: string): "admin" | "member" {
  // A member row can hold several roles, comma-separated.
  const roles = role.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

/**
 * Turns verified token claims into an Identity, or null when the caller is no
 * longer a member of the company in the token (removed since the token was
 * issued). The token's signature, issuer, audience, expiry and scope were
 * already checked by requireMcpAuth before this runs.
 */
export async function resolveIdentity(auth: HasAdapter, claims: Record<string, unknown>): Promise<Identity | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  const clientId = claims.azp;
  if (typeof userId !== "string" || typeof orgId !== "string" || typeof clientId !== "string") return null;

  const membership = await findMembership(auth, userId, orgId);
  if (!membership) return null;
  return { userId, orgId, role: toRole(membership.role), clientId };
}

/** Members of one company, with their names and emails, oldest first. */
export async function listCompanyMembers(auth: HasAdapter, orgId: string): Promise<CompanyMember[]> {
  const { adapter } = await auth.$context;
  const members = await adapter.findMany<{ userId: string; role: string; createdAt: Date }>({
    model: "member",
    where: [{ field: "organizationId", value: orgId }],
    sortBy: { field: "createdAt", direction: "asc" },
    limit: 100, // a company list for the model stays small
  });
  if (members.length === 0) return [];
  const users = await adapter.findMany<{ id: string; name: string; email: string }>({
    model: "user",
    where: [{ field: "id", operator: "in", value: members.map((m) => m.userId) }],
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return members.map((m) => ({
    userId: m.userId,
    name: byId.get(m.userId)?.name ?? "(unknown)",
    email: byId.get(m.userId)?.email ?? "(unknown)",
    role: toRole(m.role),
    joinedAt: new Date(m.createdAt).toISOString(),
  }));
}
