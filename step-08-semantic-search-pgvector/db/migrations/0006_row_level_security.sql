-- 0006: ROW-LEVEL SECURITY on every business table (book lessons 19.8 and 19.9).
--
-- The company of a request is set once per transaction:
--   SELECT set_config('app.tenant_id', '<org id>', true)   -- true = this transaction only
-- and every policy compares org_id with it. current_setting(..., true) returns
-- NULL when nothing was set, and org_id = NULL is never true, so a query with
-- no company sees no rows and can write none: it fails closed.
--
-- - ENABLE turns policies on. FORCE applies them to the table's owner too.
-- - The policy is for ALL roles (no TO clause), not just the connector, so the
--   owner's scripts must name the company as well.
-- - USING decides which rows a query may see, update or delete. WITH CHECK
--   decides which rows it may write. Both say the same thing here.
--
-- Neon's default owner role also has BYPASSRLS, which skips even FORCEd
-- policies. That's why the Worker never connects as the owner.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.categories', 'public.customers', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_lines_2nf'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  END LOOP;
END
$$;
