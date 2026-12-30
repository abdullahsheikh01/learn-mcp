import { z } from "zod";
import type { TenantContext } from "./context";

/**
 * Names that start with the company, so two companies can never share an
 * entry: KV keys, Durable Object names, cache entries and log fields. Build
 * them with these helpers, never by hand.
 */

// A company or user ID, or a key part, never holds the separator, whitespace or
// control characters, so a part can't fake a different company's prefix.
const SAFE_PART = /^[A-Za-z0-9_.@=+-]{1,128}$/;

function safe(what: string, value: string): string {
  if (!SAFE_PART.test(value)) throw new Error(`${what} is empty or has characters a tenant key may not hold`);
  return value;
}

/** A KV key (or cache key): `org:<orgId>:<part>:<part>`. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company");
  return ["org", safe("orgId", ctx.orgId), ...parts.map((part) => safe("key part", part))].join(":");
}

/**
 * A Durable Object name: `org:<orgId>:user:<userId>` for one person's state, or
 * `org:<orgId>` with { scope: "company" } for company-wide state (quotas,
 * rate limits). Always from the verified context, never from tool input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, options: { scope?: "user" | "company" } = {}): string {
  const company = `org:${safe("orgId", ctx.orgId)}`;
  return options.scope === "company" ? company : `${company}:user:${safe("userId", ctx.userId)}`;
}

/**
 * What every queue message, Workflow run, task and event carries. The handler
 * re-checks the user's CURRENT membership and role before each consequential
 * action, because the work can run long after the request that started it.
 */
export const tenantEnvelopeSchema = z
  .object({
    orgId: z.string().regex(SAFE_PART),
    userId: z.string().regex(SAFE_PART),
    requestId: z.string().min(1).max(128),
  })
  .strict();
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function makeEnvelope(ctx: Pick<TenantContext, "orgId" | "userId">, requestId: string = crypto.randomUUID()): TenantEnvelope {
  return tenantEnvelopeSchema.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId });
}

/** Checks an envelope that arrived from a queue, Workflow, task or event. Returns null when it is malformed. */
export function parseEnvelope(value: unknown): TenantEnvelope | null {
  const parsed = tenantEnvelopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
