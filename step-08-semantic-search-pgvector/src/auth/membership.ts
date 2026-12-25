import type { DBAdapter } from "@better-auth/core/db/adapter";

/**
 * Membership lookups, through Better Auth's own database adapter, so they read
 * the same `member` table the organization plugin writes, whether that is D1
 * (at run time) or SQLite (in the CLI).
 *
 * These are the source of truth for "may this person act for this company?".
 * A token only says who someone WAS when it was issued; these say who they are
 * NOW, so a removal or a demotion takes effect on the very next call.
 */

/** Anything with Better Auth's context: the auth instance from createAuth(). */
interface HasAuthContext {
  // `any`: the adapter's type parameter is the instance's full options type,
  // which differs per configuration. These helpers only call findOne and
  // findMany, which work the same for every configuration.
  $context: Promise<{ adapter: DBAdapter<any> }>;
}

export interface Membership {
  organizationId: string;
  userId: string;
  /** "admin" or "member" (the organization plugin also knows "owner"). */
  role: string;
}

export async function findMembership(auth: HasAuthContext, userId: string, organizationId: string): Promise<Membership | null> {
  const { adapter } = await auth.$context;
  return adapter.findOne<Membership>({
    model: "member",
    where: [
      { field: "userId", value: userId },
      { field: "organizationId", value: organizationId },
    ],
  });
}

/** Every company the user belongs to, oldest membership first. */
export async function listMemberships(auth: HasAuthContext, userId: string): Promise<Membership[]> {
  const { adapter } = await auth.$context;
  return adapter.findMany<Membership>({
    model: "member",
    where: [{ field: "userId", value: userId }],
    sortBy: { field: "createdAt", direction: "asc" },
  });
}
