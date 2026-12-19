import type { DBAdapter } from "@better-auth/core/db/adapter";
import { findMembership, listMemberships } from "../auth/membership";
import type { TenantContext } from "../tenant/context";

/**
 * Company life: who belongs, invitations, removal. Written through Better
 * Auth's own database adapter, because the organization plugin's endpoints
 * expect a signed-in browser session, and the connector speaks with an OAuth
 * token. Every function takes the TenantContext, so the company is always the
 * verified one, and the caller's admin role is checked by the tool before it
 * calls these (and again here for the writes).
 */

interface HasAdapter {
  // `any`: see src/auth/membership.ts.
  $context: Promise<{ adapter: DBAdapter<any> }>;
}

export interface MyCompany {
  name: string;
  role: "admin" | "member";
  /** The company this connection is for. */
  current: boolean;
}

export type Failure = { ok: false; reason: string };
export type InviteResult = { ok: true; email: string; role: "admin" | "member"; invitationId: string; expiresAt: string } | Failure;
export type RemoveResult = { ok: true; email: string } | Failure;
export type AcceptResult = { ok: true; company: string; role: "admin" | "member" } | Failure;

export interface CompanyService {
  listMine(): Promise<MyCompany[]>;
  invite(email: string, role: "admin" | "member"): Promise<InviteResult>;
  remove(email: string): Promise<RemoveResult>;
}

const INVITATION_DAYS = 7;
const roleOf = (role: string): "admin" | "member" => (role.split(",").map((r) => r.trim()).some((r) => r === "admin" || r === "owner") ? "admin" : "member");
const normalize = (email: string) => email.trim().toLowerCase();

export function companyServiceFor(auth: HasAdapter, tenant: TenantContext): CompanyService {
  return {
    listMine: () => listMyCompanies(auth, tenant),
    invite: (email, role) => inviteMember(auth, tenant, email, role),
    remove: (email) => removeMember(auth, tenant, email),
  };
}

export async function listMyCompanies(auth: HasAdapter, tenant: TenantContext): Promise<MyCompany[]> {
  const { adapter } = await auth.$context;
  const memberships = await listMemberships(auth, tenant.userId);
  if (memberships.length === 0) return [];
  const orgs = await adapter.findMany<{ id: string; name: string }>({
    model: "organization",
    where: [{ field: "id", operator: "in", value: memberships.map((m) => m.organizationId) }],
  });
  const names = new Map(orgs.map((o) => [o.id, o.name]));
  return memberships.map((m) => ({ name: names.get(m.organizationId) ?? "(unnamed company)", role: roleOf(m.role), current: m.organizationId === tenant.orgId }));
}

/** Creates (or renews) a pending invitation for an email address. Admin only. */
export async function inviteMember(auth: HasAdapter, tenant: TenantContext, rawEmail: string, role: "admin" | "member"): Promise<InviteResult> {
  if (tenant.role !== "admin") return { ok: false, reason: "Only company admins can invite people." };
  const { adapter } = await auth.$context;
  const email = normalize(rawEmail);

  // Already in the company? Say so instead of inviting them again.
  const existing = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  if (existing && (await findMembership(auth, existing.id, tenant.orgId))) return { ok: false, reason: `${email} is already a member of this company.` };

  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  // One pending invitation per company and email: inviting again renews it (idempotent).
  const pending = await adapter.findOne<{ id: string }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  if (pending) {
    await adapter.update({ model: "invitation", where: [{ field: "id", value: pending.id }], update: { role, expiresAt, inviterId: tenant.userId } });
    return { ok: true, email, role, invitationId: pending.id, expiresAt: expiresAt.toISOString() };
  }
  const created = await adapter.create<{ id: string }>({
    model: "invitation",
    data: { organizationId: tenant.orgId, email, role, status: "pending", expiresAt, createdAt: now, inviterId: tenant.userId },
  });
  return { ok: true, email, role, invitationId: created.id, expiresAt: expiresAt.toISOString() };
}

/** Removes a person from the caller's company. Admin only. Their access ends on their next call. */
export async function removeMember(auth: HasAdapter, tenant: TenantContext, rawEmail: string): Promise<RemoveResult> {
  if (tenant.role !== "admin") return { ok: false, reason: "Only company admins can remove people." };
  const { adapter } = await auth.$context;
  const email = normalize(rawEmail);
  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  const membership = user ? await findMembership(auth, user.id, tenant.orgId) : null;
  // The same answer for "no such person" and "not in your company": it doesn't reveal who has an account elsewhere.
  if (!user || !membership) return { ok: false, reason: `${email} is not a member of this company.` };
  if (user.id === tenant.userId) return { ok: false, reason: "You can't remove yourself. Ask another admin." };

  // Never leave a company with nobody who can manage it.
  if (roleOf(membership.role) === "admin") {
    const members = await adapter.findMany<{ userId: string; role: string }>({ model: "member", where: [{ field: "organizationId", value: tenant.orgId }], limit: 1000 });
    if (members.filter((m) => roleOf(m.role) === "admin").length <= 1) return { ok: false, reason: "That is the company's last admin. Make someone else an admin first." };
  }
  await adapter.delete({ model: "member", where: [{ field: "userId", value: user.id }, { field: "organizationId", value: tenant.orgId }] });
  return { ok: true, email };
}

export interface InvitationView {
  company: string;
  role: "admin" | "member";
  email: string;
}

/** What an invitation link is for, or why it isn't usable. For the accept page. */
export async function describeInvitation(auth: HasAdapter, invitationId: string): Promise<{ ok: true; invitation: InvitationView } | Failure> {
  const { adapter } = await auth.$context;
  const invitation = await adapter.findOne<{ id: string; organizationId: string; email: string; role: string | null; status: string; expiresAt: Date | string | number }>({
    model: "invitation",
    where: [{ field: "id", value: invitationId }],
  });
  const expired = !invitation || new Date(invitation.expiresAt).getTime() < Date.now();
  if (!invitation || invitation.status !== "pending" || expired) return { ok: false, reason: "This invitation is not valid any more. Ask an admin to invite you again." };
  const org = await adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: invitation.organizationId }] });
  return { ok: true, invitation: { company: org?.name ?? "a company", role: roleOf(invitation.role ?? "member"), email: invitation.email } };
}

/**
 * Accepts an invitation for the signed-in user. Two things must both hold: the
 * person has the invitation's link (its ID is long and random), and the email
 * on their signed-in account is the one invited. The server sends no email in
 * this step, so the account's address is not verified: see TENANCY.md.
 */
export async function acceptInvitation(auth: HasAdapter, user: { id: string; email: string }, invitationId: string): Promise<AcceptResult> {
  const found = await describeInvitation(auth, invitationId);
  if (!found.ok) return found;
  if (normalize(user.email) !== normalize(found.invitation.email)) {
    return { ok: false, reason: "This invitation was sent to a different email address than your account's." };
  }
  const { adapter } = await auth.$context;
  const invitation = (await adapter.findOne<{ organizationId: string }>({ model: "invitation", where: [{ field: "id", value: invitationId }] }))!;
  if (!(await findMembership(auth, user.id, invitation.organizationId))) {
    await adapter.create({ model: "member", data: { organizationId: invitation.organizationId, userId: user.id, role: found.invitation.role, createdAt: new Date() } });
  }
  await adapter.update({ model: "invitation", where: [{ field: "id", value: invitationId }], update: { status: "accepted" } });
  return { ok: true, company: found.invitation.company, role: found.invitation.role };
}
