import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant/context";
import { tenantKey } from "../tenant/helpers";

/** The currencies a company may report in. The same list is a CHECK in migration 0008. */
export const CURRENCIES = ["USD", "EUR", "GBP", "PKR", "AED", "SAR", "INR"] as const;

export const settingsSchema = z.object({
  currency: z.enum(CURRENCIES),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0).max(1_000_000_000),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

/** What a company that has never saved settings gets. */
export const DEFAULT_SETTINGS: CompanySettings = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 0 };

// A cache entry lives at most an hour even if nobody updates it. Updates clear it at once.
const CACHE_SECONDS = 3600;

interface SettingsRow {
  currency: CompanySettings["currency"];
  fiscal_year_start_month: number;
  sales_threshold: string; // numeric comes back as text
}

const fromRow = (row: SettingsRow): CompanySettings => ({
  currency: row.currency,
  fiscal_year_start_month: row.fiscal_year_start_month,
  sales_threshold: Number(row.sales_threshold),
});

/**
 * The company's settings: from Workers KV when cached, else from Neon (the
 * source of truth), then cached. The key starts with the company, built by
 * tenantKey, so one company can never read another's entry.
 */
export async function getSettings(ctx: TenantContext): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  const cached = settingsSchema.safeParse(await env.SETTINGS_KV.get(key, "json"));
  if (cached.success) return cached.data;

  const rows = await forTenant(ctx, async (db) =>
    (await db.query<SettingsRow>("SELECT currency, fiscal_year_start_month, sales_threshold FROM company_settings")).rows,
  );
  const settings = rows[0] ? fromRow(rows[0]) : DEFAULT_SETTINGS;
  await env.SETTINGS_KV.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

/**
 * Saves the changed fields (the rest stay as they are), then clears the cache.
 * The company is the context's: the row-level security policy refuses a write
 * for any other company even if this code were wrong.
 */
export async function updateSettings(ctx: TenantContext, patch: Partial<CompanySettings>): Promise<CompanySettings> {
  const next = settingsSchema.parse({ ...(await currentSettings(ctx)), ...patch });
  await forTenant(ctx, (db) =>
    db.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency, fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
             sales_threshold = EXCLUDED.sales_threshold, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [ctx.orgId, next.currency, next.fiscal_year_start_month, next.sales_threshold, ctx.userId],
    ),
  );
  // After the write: a read between the two would re-cache the old value, but
  // it would be deleted here, and the next read loads the new one.
  await env.SETTINGS_KV.delete(tenantKey(ctx, "settings"));
  return next;
}

/** The database's value, skipping the cache, so an update starts from the truth. */
async function currentSettings(ctx: TenantContext): Promise<CompanySettings> {
  const rows = await forTenant(ctx, async (db) =>
    (await db.query<SettingsRow>("SELECT currency, fiscal_year_start_month, sales_threshold FROM company_settings")).rows,
  );
  return rows[0] ? fromRow(rows[0]) : DEFAULT_SETTINGS;
}
