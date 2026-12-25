-- 0005: THE SERVER'S OWN DATABASE ROLE (least privilege).
--
-- Two roles, two jobs:
-- - The OWNER role (neondb_owner on Neon) runs migrations and scripts. It can
--   change the schema. The Worker never uses it.
-- - stockroom_connector is the role the Worker connects as, through
--   Hyperdrive. It can read the business tables and add orders, and nothing
--   else: it can't change the schema, truncate a table or skip row-level
--   security.
--
-- Created HERE, in SQL, and not in the Neon console: a role made in the console
-- or API joins neon_superuser, which has BYPASSRLS and skips every policy
-- (book lesson 19.10). CREATE ROLE gives NOBYPASSRLS unless asked otherwise;
-- the options are spelled out so nobody has to remember that.
--
-- No password here: a password in a migration file would be committed. Run
-- `npm run db:connector` to set a random one (it never prints it).
-- The role has no password, so it can't sign in until you do.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector' AND (rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb)) THEN
    -- Roles belong to the whole server, not to one database, so it may exist
    -- already (another branch's copy, or a test run). It must not be able to
    -- skip the policies: stop here instead of guessing.
    RAISE EXCEPTION 'stockroom_connector exists but has BYPASSRLS, superuser, CREATEROLE or CREATEDB. Drop it and run the migration again.';
  END IF;
END
$$;

-- Nothing is granted by default: a new table stays invisible to the connector
-- until a migration grants it on purpose.
REVOKE ALL ON SCHEMA public, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- Reads: the business tables, and the old spreadsheet compare_designs reads.
GRANT SELECT ON categories, customers, products, orders, order_items, staging.flat_sales TO stockroom_connector;
-- Writes: only what create_order needs (an order and its lines). No UPDATE or
-- DELETE, and no INSERT on customers or products: the server can't change them.
GRANT INSERT ON orders, order_items TO stockroom_connector;

-- The 1NF and 2NF teaching tables and the migration bookkeeping are not for
-- the server.
REVOKE ALL ON staging.sales_1nf, staging.orders_2nf, staging.products_2nf, staging.order_lines_2nf, schema_migrations
  FROM stockroom_connector, PUBLIC;

-- TRUNCATE ignores row-level security (it empties a table without reading its
-- rows), so neither role gets it. The owner can't truncate by accident either;
-- the connector never had the right.
REVOKE TRUNCATE ON categories, customers, products, orders, order_items,
  staging.flat_sales, staging.sales_1nf, staging.orders_2nf, staging.products_2nf, staging.order_lines_2nf
  FROM PUBLIC, stockroom_connector, CURRENT_USER;
