-- 0002: FIRST NORMAL FORM (1NF).
--
-- The rule: every cell holds ONE value of the column's type (no lists, no
-- "product1, product2"), and every row can be told apart by a key.
--
-- What breaks it in staging.flat_sales:
-- - product_name, product_category, unit_price and quantity hold LISTS on the
--   phone orders PH-001 to PH-005 ("Green Tea 30 bags, Honey 500g" with
--   "380, 1350" and "5, 2"): several order lines squeezed into one row.
-- - unit_price and quantity are text, so the database can't check that they
--   are numbers, and SUM(unit_price * quantity) fails on the lists.
-- - The only key is row_no, a spreadsheet row number. Nothing stops the same
--   product being entered twice on one order.
--
-- The fix: one row per product per order, with real types, and a key made of
-- what really identifies a line: (org_id, order_no, product_name).
-- Everything else is still repeated; 2NF deals with that next.

CREATE TABLE staging.sales_1nf (
  org_id           text          NOT NULL,
  order_no         text          NOT NULL,
  product_name     text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  quantity         integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_no, product_name)
);

-- Split each list into one row per item. unnest() over several arrays walks
-- them side by side: the 1st name with the 1st price and the 1st quantity, and
-- so on. A single-row value splits into a one-item list, so the same query
-- handles normal rows too.
-- PH-003 and PH-005 list several products but only ONE category ("Cleaning"),
-- meaning all of them; that single category is used for every item.
INSERT INTO staging.sales_1nf
  (org_id, order_no, product_name, order_date, customer_name, customer_email, customer_city,
   product_category, unit_price, quantity)
SELECT
  f.org_id,
  f.order_no,
  trim(item.product_name),
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(CASE
         WHEN cardinality(string_to_array(f.product_category, ',')) = 1 THEN f.product_category
         ELSE item.product_category
       END),
  trim(item.unit_price)::numeric(12,2),
  trim(item.quantity)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.product_category, ','),
  string_to_array(f.unit_price, ','),
  string_to_array(f.quantity, ',')
) AS item (product_name, product_category, unit_price, quantity);
