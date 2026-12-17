-- 0003: SECOND NORMAL FORM (2NF).
--
-- The rule: the table is in 1NF, and every non-key column depends on the
-- WHOLE key, not on part of it. (It only matters when the key has several
-- columns, as ours does.)
--
-- staging.sales_1nf's key is (org_id, order_no, product_name). Ask of each
-- other column: "to know this, do I need the whole key, or only part of it?"
-- - order_date, customer_name, customer_email, customer_city: the order
--   number alone decides them. They depend on PART of the key (order_no),
--   so they repeat on every line of the order.
-- - product_category: the product alone decides it. PART of the key
--   (product_name), so it repeats on every sale of the product.
-- - quantity and unit_price: they need the whole key: how many of THIS
--   product on THIS order, at what price on THIS line. They stay.
--
-- The fix: move each partial dependency into a table whose whole key is the
-- part it depends on: orders (key order_no) and products (key product_name).
-- The lines keep the full key and point at both with foreign keys.
-- Every key starts with org_id, so the company is part of every identity.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id           text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  -- The catalog price TODAY: the price of its latest sale. Not the same fact
  -- as the price on an old order line (see order_lines_2nf.unit_price).
  list_price       numeric(12,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_no     text          NOT NULL,
  product_name text          NOT NULL,
  quantity     integer       NOT NULL CHECK (quantity > 0),
  unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_no, product_name),
  FOREIGN KEY (org_id, order_no)     REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- One row per order. Every line of an order carries the same date and
-- customer, so any line will do; DISTINCT ON takes the first.
INSERT INTO staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_no)
  org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_no;

-- One row per product, with its category and its most recent price.
INSERT INTO staging.products_2nf (org_id, product_name, product_category, list_price)
SELECT DISTINCT ON (org_id, product_name)
  org_id, product_name, product_category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_no DESC;

INSERT INTO staging.order_lines_2nf (org_id, order_no, product_name, quantity, unit_price)
SELECT org_id, order_no, product_name, quantity, unit_price
FROM staging.sales_1nf;
