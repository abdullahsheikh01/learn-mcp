-- The three anomalies of the flat sales sheet (staging.flat_sales), shown with
-- queries. Read-only to run: every change is inside BEGIN ... ROLLBACK, so the
-- table is the same afterwards. Blocks are separated by "-- ---" lines.

-- ---------------------------------------------------------------------------
-- 0. The damage already in the sheet: one customer, several answers.
-- Margalla Mart moved in August, so it has two cities; Al-Noor has two emails
-- because a rep mistyped one row. "What is this customer's city?" has no
-- single answer, because the city is stored once per ORDER LINE, not once per customer.
SELECT customer_name,
       count(DISTINCT customer_city)                       AS cities,
       string_agg(DISTINCT customer_city, ' / ')           AS city_values,
       count(DISTINCT customer_email)                      AS emails,
       string_agg(DISTINCT customer_email, ' / ')          AS email_values
FROM staging.flat_sales
WHERE org_id = 'demo'
GROUP BY customer_name
HAVING count(DISTINCT customer_city) > 1 OR count(DISTINCT customer_email) > 1;

-- ---------------------------------------------------------------------------
-- 1a. UPDATE ANOMALY: one fact, stored on many rows.
-- Al-Noor changes its email. How many rows hold that one fact?
SELECT count(*) AS rows_holding_al_noor_email
FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_name = 'Al-Noor General Store';

-- ---------------------------------------------------------------------------
-- 1b. ...so a normal edit (the clerk fixes the email on the latest order only,
-- the row they had open) leaves the customer with three emails at once.
BEGIN;
UPDATE staging.flat_sales
SET customer_email = 'procurement@alnoor-store.example'
WHERE org_id = 'demo'
  AND order_no = (SELECT max(order_no) FROM staging.flat_sales
                  WHERE org_id = 'demo' AND customer_name = 'Al-Noor General Store' AND order_no LIKE 'SO-%');
SELECT customer_email, count(*) AS order_lines
FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_name = 'Al-Noor General Store'
GROUP BY customer_email
ORDER BY order_lines DESC;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 2a. INSERT ANOMALY: a fact that can't be stored on its own.
-- Stockroom adds a new product, Desi Ghee 1kg at 2,400, before anyone has
-- bought it. A row needs an order, a date and a customer, so it is refused.
INSERT INTO staging.flat_sales (org_id, product_name, product_category, unit_price)
VALUES ('demo', 'Desi Ghee 1kg', 'Cooking Oil', '2400');

-- ---------------------------------------------------------------------------
-- 2b. ...and the usual workaround, a fake order, corrupts the numbers:
-- a customer "nobody" appears, and the order count goes up by one sale that never happened.
BEGIN;
SELECT count(DISTINCT order_no) AS orders_before, count(DISTINCT customer_name) AS customers_before
FROM staging.flat_sales WHERE org_id = 'demo';
INSERT INTO staging.flat_sales
  (org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
VALUES ('demo', 'DUMMY-1', CURRENT_DATE, '(no customer)', '-', '-',
        'Desi Ghee 1kg', 'Cooking Oil', '2400', '0');
SELECT count(DISTINCT order_no) AS orders_after, count(DISTINCT customer_name) AS customers_after
FROM staging.flat_sales WHERE org_id = 'demo';
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 3. DELETE ANOMALY: deleting an order deletes facts that aren't about the order.
-- Shifa Medical & General Store cancels PH-006, its only order. Deleting that
-- one row also deletes everything we knew about Shifa (email, city) and about
-- Kashmiri Saffron 2g (category, price), which nobody else bought.
BEGIN;
SELECT
  (SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND customer_name = 'Shifa Medical & General Store') AS shifa_rows_before,
  (SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND product_name = 'Kashmiri Saffron 2g')            AS saffron_rows_before;
DELETE FROM staging.flat_sales WHERE org_id = 'demo' AND order_no = 'PH-006';
SELECT
  (SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND customer_name = 'Shifa Medical & General Store') AS shifa_rows_after,
  (SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND product_name = 'Kashmiri Saffron 2g')            AS saffron_rows_after,
  (SELECT customer_email FROM staging.flat_sales WHERE org_id = 'demo' AND customer_name = 'Shifa Medical & General Store' LIMIT 1) AS shifa_email_now;
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 4. Bonus, the 1NF problem: one cell, several products. The obvious revenue
-- query can't even read these rows.
SELECT order_no, product_name, unit_price, quantity
FROM staging.flat_sales
WHERE org_id = 'demo' AND product_name LIKE '%,%'
ORDER BY order_no;

-- ---------------------------------------------------------------------------
-- 4b. ...SUM(price * quantity) fails on the first list it meets.
SELECT sum(unit_price::numeric * quantity::int) AS revenue
FROM staging.flat_sales
WHERE org_id = 'demo';
