import type { DBAdapter } from "@better-auth/core/db/adapter";
import { type CompanyMember, type Identity, resolveIdentity } from "../auth/identity";
import type { CompanyService } from "../company/service";
import type { DatabaseBinding, Route, Tier } from "../db/router";

export type { Tier };

/**
 * Who a request is for, resolved ONCE per request from the verified token and
 * the database, then handed to every tool, resource and prompt. It is the only
 * source of the company and the user: no handler takes either from its input.
 */
export interface TenantContext {
  /** The company chosen when the user connected, from the token. */
  orgId: string;
  userId: string;
  /** Read from the member table on THIS request, never from the token. */
  role: Identity["role"];
  tier: Tier;
  /** The binding of the database holding this company's data. Only the tenant router uses it (forTenant reads it). */
  database: DatabaseBinding;
  /** The AI app (OAuth client) the user connected through. */
  clientId: string;
}

/** What one /mcp request knows about its caller, handed to the server factory. */
export interface CallerContext {
  tenant: TenantContext;
  /** The caller's company's members. Tools must check the role before using it. */
  listCompanyMembers: () => Promise<CompanyMember[]>;
  /** Company life (list my companies, invite, remove), already bound to this tenant. */
  company: CompanyService;
}

interface HasAdapter {
  // `any`: see src/auth/membership.ts; only findOne and findMany are used.
  $context: Promise<{ adapter: DBAdapter<any> }>;
}

/** Looks up where a company's data lives (src/db/tenant.ts lookupRoute reads the `tenants` table). */
export type RouteLookup = (orgId: string) => Promise<Route>;

/**
 * Turns verified token claims into a TenantContext, or null when the caller is
 * no longer a member of the company in the token (removed since it was
 * issued). A demoted admin comes back with role "member" on the very next call.
 */
export async function resolveTenant(
  auth: HasAdapter,
  claims: Record<string, unknown>,
  routeOf: RouteLookup,
): Promise<TenantContext | null> {
  const identity = await resolveIdentity(auth, claims);
  if (!identity) return null;
  const route = await routeOf(identity.orgId);
  return { orgId: identity.orgId, userId: identity.userId, role: identity.role, tier: route.tier, database: route.database, clientId: identity.clientId };
}
