-- 0008: per-company settings (step 7). One row per company, in the company's own
-- database (shared or dedicated), under the same forced row-level security as
-- every business table. A company with no row uses the defaults in
-- src/company/settings.ts.
--
-- The Worker's role may read, insert and update its own company's row (the
-- policy checks org_id on both), and nothing else.

CREATE TABLE company_settings (
  org_id                  text           PRIMARY KEY,
  currency                text           NOT NULL CHECK (currency IN ('USD', 'EUR', 'GBP', 'PKR', 'AED', 'SAR', 'INR')),
  fiscal_year_start_month integer        NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz    NOT NULL DEFAULT now(),
  -- Who changed it last, for the audit trail (step 16). A user ID from the verified token.
  updated_by              text           NOT NULL
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;

-- TRUNCATE ignores row-level security, so neither role gets it (as in 0005).
REVOKE TRUNCATE ON company_settings FROM PUBLIC, stockroom_connector, CURRENT_USER;
