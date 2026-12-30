-- 0007: which database each company's data lives in (step 7, the tenant router).
--
-- Companies without a row are "shared": they use the shared tables, guarded by
-- the row-level security from 0006. A company with a row of tier 'enterprise'
-- has its own Neon database, reached through its own Hyperdrive binding.
--
-- This table lives in the SHARED database. The same migration also runs on each
-- dedicated database (every database gets every migration), where it stays empty.
--
-- It has the same row-level security as every business table: the router reads
-- a company's own row inside that company's transaction, so no company can read
-- another's tier or binding. Only the owner's script (npm run db:tenant) writes
-- it; the connector can only read.

CREATE TABLE tenants (
  org_id           text        PRIMARY KEY,
  tier             text        NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of the Hyperdrive binding in cloudflare.config.ts. The Worker only
  -- accepts names on its own allow-list (src/db/router.ts), so a row can't make
  -- it connect somewhere new.
  database_binding text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- A shared company has no binding of its own; an enterprise company needs one.
  CONSTRAINT tenants_binding_matches_tier CHECK (
    (tier = 'shared' AND database_binding IS NULL) OR (tier = 'enterprise' AND database_binding IS NOT NULL)
  )
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT ON tenants TO stockroom_connector;

-- TRUNCATE ignores row-level security, so neither role gets it (as in 0005).
REVOKE TRUNCATE ON tenants FROM PUBLIC, stockroom_connector, CURRENT_USER;
