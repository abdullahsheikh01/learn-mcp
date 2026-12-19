-- 0004: THIRD NORMAL FORM (3NF), and the real sales schema.
--
-- The rule: the table is in 2NF, and no non-key column depends on ANOTHER
-- non-key column. Every fact depends on "the key, the whole key, and nothing
-- but the key".
--
-- What breaks it in the 2NF tables:
-- - staging.orders_2nf: customer_email and customer_city depend on
--   customer_name, which is not the key (order_no is). That's a transitive
--   dependency: order_no -> customer_name -> customer_email, customer_city. So a
--   customer's email and city still repeat on every order. That's why Al-Noor
--   has two emails and Margalla Mart two cities.
-- - staging.products_2nf: product_category is a category NAME typed on every
--   product. Strictly, that alone is not a 3NF break (the category depends on
--   the product). We still give categories their own table, because a category
--   is a thing the business manages: renaming "Personal Care" would otherwise
--   touch every product in it, and a typo would quietly create a new category.
--
-- The fix: customers and categories get their own tables, and orders and
-- products point at them.
--
-- These are the tables the server uses, in the public schema. Each row is
-- owned by a company: org_id is the organization's ID from step 4's sign-in
-- (Better Auth, in D1). D1 and Neon are different databases, so Postgres
-- can't check that ID against D1. The server never takes it from a tool's
-- input: it comes from the verified token.
--
-- The company is part of EVERY key (book lesson 19.7):
-- - Primary keys are (org_id, <id>), so two companies can never share a row.
-- - Foreign keys include org_id, so a row can only point at a row of the
--   SAME company. An order of company A naming customer 7 of company B is
--   rejected by Postgres itself, not just by our code.

CREATE TABLE categories (
  org_id      text   NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE customers (
  org_id      text   NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> ''),
  -- One customer, one email: the email identifies the customer within a company.
  email       text   NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  city        text   NOT NULL CHECK (btrim(city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE products (
  org_id      text          NOT NULL,
  product_id  bigint        GENERATED ALWAYS AS IDENTITY,
  category_id bigint        NOT NULL,
  name        text          NOT NULL CHECK (btrim(name) <> ''),
  -- What the product costs TODAY. Changing it never changes an old sale.
  list_price  numeric(12,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      text   NOT NULL,
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  -- The number people see and type ("SO-0001", "PH-006"); unique per company.
  order_no    text   NOT NULL CHECK (btrim(order_no) <> ''),
  customer_id bigint NOT NULL,
  order_date  date   NOT NULL CHECK (order_date >= DATE '2000-01-01'),
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  -- RESTRICT (the default): a customer with orders can't be deleted, so
  -- cancelling an order never deletes the customer. That was the delete anomaly.
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text          NOT NULL,
  order_id   bigint        NOT NULL,
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  -- A COPY ON PURPOSE. 3NF says the price is a fact about the product, so it
  -- belongs in products.list_price only. But the price on an order line is a
  -- DIFFERENT fact: what this customer agreed to pay on that day. Tea went up
  -- 8% on 1 July; if lines looked the price up from products, every January
  -- invoice and last year's revenue would change with it. So each line keeps
  -- the price it was sold at, copied from list_price when the order is made,
  -- and never updated afterwards.
  unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  -- The lines are part of the order: deleting an order deletes its lines.
  FOREIGN KEY (org_id, order_id)   REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  -- A product that has been sold can't be deleted.
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Postgres indexes primary keys and UNIQUE columns itself, but not foreign
-- keys. These make "orders of this customer", "lines with this product" and
-- "products in this category" fast, and keep deletes from scanning a table.
CREATE INDEX orders_customer_idx      ON orders      (org_id, customer_id);
CREATE INDEX orders_date_idx          ON orders      (org_id, order_date);
CREATE INDEX order_items_product_idx  ON order_items (org_id, product_id);
CREATE INDEX products_category_idx    ON products    (org_id, category_id);

-- ---------------------------------------------------------------------------
-- Move the demo company's data from the 2NF tables into the real ones.
-- ---------------------------------------------------------------------------

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, product_category
FROM staging.products_2nf
ORDER BY org_id, product_category;

-- One row per customer. Their repeated facts disagreed in the sheet, so we
-- decide which one is true, once:
-- - email: the one used on most orders (Al-Noor's ".exmaple" typo loses).
-- - city: the one on their LATEST order (Margalla Mart is in Islamabad now).
--   If the business ever needs "where did this order go", that is a delivery
--   address on the order, a different fact from where the customer is.
INSERT INTO customers (org_id, name, email, city)
SELECT
  o.org_id,
  o.customer_name,
  mode() WITHIN GROUP (ORDER BY o.customer_email),
  (array_agg(o.customer_city ORDER BY o.order_date DESC, o.order_no DESC))[1]
FROM staging.orders_2nf AS o
GROUP BY o.org_id, o.customer_name
ORDER BY o.org_id, o.customer_name;

INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name, p.list_price
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.product_category
ORDER BY p.org_id, p.product_name;

INSERT INTO orders (org_id, order_no, customer_id, order_date)
SELECT o.org_id, o.order_no, cu.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS cu ON cu.org_id = o.org_id AND cu.name = o.customer_name
ORDER BY o.org_id, o.order_date, o.order_no;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf AS l
JOIN orders   AS o ON o.org_id = l.org_id AND o.order_no = l.order_no
JOIN products AS p ON p.org_id = l.org_id AND p.name = l.product_name;
