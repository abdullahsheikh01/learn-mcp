-- 0001: the flat sales spreadsheet, loaded as it arrived.
--
-- Stockroom's demo company (org_id 'demo'), a distributor selling groceries and
-- household goods to shops, kept a year of sales (December 2025 to November
-- 2026) in one spreadsheet: ONE ROW PER ORDER LINE, with the customer's name,
-- email and city and the product's name, category and price typed again on
-- every row. This table keeps it exactly like that, on purpose, in its own
-- `staging` schema, so we can see what goes wrong (instruction 4) before we
-- normalize it (instruction 5). Nothing in the server writes to it.
--
-- Prices are in Pakistani rupees (PKR). Emails use the reserved .example
-- domain, so none of them can belong to a real business.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  -- The spreadsheet's row number. It identifies a ROW of the sheet, not a
  -- customer, product or order: those have no key of their own here.
  row_no           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The company (tenant) the sheet belongs to. Every business row carries it.
  org_id           text NOT NULL,
  order_no         text NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  -- Text, not numbers, because that is how the sheet stores them: a few rows
  -- hold a LIST of products in one cell ("Honey 500g, Green Tea 30 bags"),
  -- with matching lists of categories, prices and quantities.
  product_name     text NOT NULL,
  product_category text NOT NULL,
  unit_price       text NOT NULL,
  quantity         text NOT NULL
);

-- ---------------------------------------------------------------------------
-- The bulk of the sheet: 420 orders exported from the till system.
-- Generated, but deterministic: hashtext() of a fixed string always gives the
-- same number, so every branch (dev, step-05, the test database) gets exactly
-- the same rows and the same totals.
-- ---------------------------------------------------------------------------
INSERT INTO staging.flat_sales
  (org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
WITH customers (c, name, email, city) AS (
  VALUES
    (1,  'Al-Noor General Store',  'buying@alnoor-store.example',      'Lahore'),
    (2,  'Madina Cash & Carry',    'orders@madina-cc.example',         'Karachi'),
    (3,  'Margalla Mart',          'purchase@margalla-mart.example',   'Rawalpindi'),
    (4,  'City Super Store',       'accounts@citysuper.example',       'Faisalabad'),
    (5,  'Bismillah Traders',      'bismillah.traders@mail.example',   'Multan'),
    (6,  'Green Valley Grocers',   'hello@greenvalley.example',        'Islamabad'),
    (7,  'Khyber Kiryana',         'khyber.kiryana@mail.example',      'Peshawar'),
    (8,  'Sea Breeze Mart',        'orders@seabreeze-mart.example',    'Karachi'),
    (9,  'Ravi Wholesale',         'ravi.wholesale@mail.example',      'Lahore'),
    (10, 'Indus Retail',           'buying@indus-retail.example',      'Hyderabad'),
    (11, 'Sunrise Superstore',     'sunrise@sunrise-ss.example',       'Lahore'),
    (12, 'Shalimar Stores',        'shalimar@shalimar-stores.example', 'Lahore'),
    (13, 'Clifton Corner Shop',    'cliftoncorner@mail.example',       'Karachi'),
    (14, 'Gulberg Fresh',          'orders@gulbergfresh.example',      'Lahore'),
    (15, 'Bahria Mini Mart',       'bahria.mart@mail.example',         'Rawalpindi'),
    (16, 'Chenab Traders',         'chenab@chenab-traders.example',    'Faisalabad'),
    (17, 'Quetta Kiryana House',   'qkh@mail.example',                 'Quetta'),
    (18, 'Saddar Grocery',         'saddar.grocery@mail.example',      'Peshawar'),
    (19, 'Model Town Mart',        'mtm@modeltownmart.example',        'Lahore'),
    (20, 'Hilltop Store',          'hilltop@hilltop-store.example',    'Murree'),
    (21, 'Tariq Road Traders',     'trt@mail.example',                 'Karachi'),
    (22, 'Blue Area Pantry',       'pantry@bluearea.example',          'Islamabad'),
    (23, 'Canal View Store',       'canalview@mail.example',           'Multan')
),
products (p, name, category, price) AS (
  VALUES
    (1,  'Danedar Black Tea 950g',       'Tea',           1650),
    (2,  'Green Tea 30 bags',            'Tea',           380),
    (3,  'Kashmiri Chai Mix 400g',       'Tea',           720),
    (4,  'Basmati Rice 5kg',             'Rice',          2150),
    (5,  'Sella Rice 5kg',               'Rice',          1850),
    (6,  'Sunflower Oil 5L',             'Cooking Oil',   3150),
    (7,  'Canola Oil 5L',                'Cooking Oil',   3350),
    (8,  'Banaspati Ghee 2.5kg',         'Cooking Oil',   1700),
    (9,  'Red Chilli Powder 200g',       'Spices',        340),
    (10, 'Turmeric Powder 200g',         'Spices',        260),
    (11, 'Biryani Masala 50g',           'Spices',        120),
    (12, 'Garam Masala 100g',            'Spices',        290),
    (13, 'Honey 500g',                   'Pantry',        1350),
    (14, 'White Sugar 1kg',              'Pantry',        165),
    (15, 'Chickpeas 1kg',                'Pantry',        420),
    (16, 'Red Lentils 1kg',              'Pantry',        380),
    (17, 'Wheat Flour 10kg',             'Pantry',        1400),
    (18, 'Mango Juice 1L',               'Beverages',     330),
    (19, 'Mineral Water 1.5L (6 pack)',  'Beverages',     540),
    (20, 'Dishwash Liquid 500ml',        'Cleaning',      310),
    (21, 'Laundry Powder 1kg',           'Cleaning',      450),
    (22, 'Floor Cleaner 1L',             'Cleaning',      395),
    (23, 'Herbal Shampoo 400ml',         'Personal Care', 690),
    (24, 'Bath Soap (4 pack)',           'Personal Care', 480),
    (25, 'Toothpaste 150g',              'Personal Care', 280),
    (26, 'Salted Biscuits (12 pack)',    'Snacks',        360),
    (27, 'Nimko Mix 400g',               'Snacks',        450)
),
raw_orders AS (
  SELECT
    n,
    DATE '2025-12-01' + (abs(hashtext('day:' || n)::bigint) % 365)::int AS order_date,
    -- Squaring skews the choice, so a few big customers place most orders,
    -- as in real distribution.
    1 + floor(power((abs(hashtext('cust:' || n)::bigint) % 1000) / 1000.0, 2) * 23)::int AS c,
    1 + (abs(hashtext('lines:' || n)::bigint) % 4)::int AS line_count
  FROM generate_series(1, 420) AS n
),
orders AS (
  -- Order numbers follow the date, as the till issues them.
  SELECT 'SO-' || to_char(row_number() OVER (ORDER BY order_date, n), 'FM0000') AS order_no, *
  FROM raw_orders
),
lines AS (
  -- Steps of 7 through 27 products, so one order never lists a product twice.
  SELECT
    o.*,
    1 + ((abs(hashtext('prod:' || o.n)::bigint) + k * 7) % 27)::int AS p,
    1 + (abs(hashtext('qty:' || o.n || ':' || k)::bigint) % 12)::int AS qty
  FROM orders AS o
  CROSS JOIN LATERAL generate_series(0, o.line_count - 1) AS k
)
SELECT
  'demo',
  l.order_no,
  l.order_date,
  cu.name,
  cu.email,
  -- Margalla Mart moved to Islamabad in mid-August. Rows typed after that
  -- say Islamabad; the older rows still say Rawalpindi. Nobody went back to
  -- change them, and in this design every one of them would have to be changed.
  CASE WHEN cu.c = 3 AND l.order_date >= DATE '2026-08-15' THEN 'Islamabad' ELSE cu.city END,
  pr.name,
  pr.category,
  -- Tea and cooking oil went up 8% on 1 July. The price on an old order line
  -- must stay what the customer paid then.
  (CASE
     WHEN l.order_date >= DATE '2026-07-01' AND pr.category IN ('Tea', 'Cooking Oil')
     THEN round(pr.price * 1.08)
     ELSE pr.price
   END)::text,
  l.qty::text
FROM lines AS l
JOIN customers AS cu USING (c)
JOIN products AS pr USING (p)
ORDER BY l.order_no, l.p;

-- ---------------------------------------------------------------------------
-- Phone orders, typed in by hand by a sales rep. This is where the sheet gets
-- messy:
-- - PH-001 to PH-005 put several products in one cell, with matching lists
--   of categories, prices and quantities.
-- - PH-001 has a typo in Al-Noor's email (".exmaple").
-- - PH-006 is the ONLY order from Shifa Medical & General Store, and the ONLY
--   sale of Kashmiri Saffron 2g.
-- ---------------------------------------------------------------------------
INSERT INTO staging.flat_sales
  (org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
VALUES
  ('demo', 'PH-001', DATE '2026-02-14', 'Al-Noor General Store', 'buying@alnoor-store.exmaple', 'Lahore',
   'Green Tea 30 bags, Honey 500g', 'Tea, Pantry', '380, 1350', '5, 2'),
  ('demo', 'PH-002', DATE '2026-03-03', 'Madina Cash & Carry', 'orders@madina-cc.example', 'Karachi',
   'Basmati Rice 5kg, Sella Rice 5kg', 'Rice, Rice', '2150, 1850', '10, 6'),
  ('demo', 'PH-003', DATE '2026-05-20', 'City Super Store', 'accounts@citysuper.example', 'Faisalabad',
   'Dishwash Liquid 500ml, Laundry Powder 1kg, Floor Cleaner 1L', 'Cleaning', '310, 450, 395', '12, 8, 6'),
  ('demo', 'PH-004', DATE '2026-08-02', 'Khyber Kiryana', 'khyber.kiryana@mail.example', 'Peshawar',
   'Red Chilli Powder 200g, Garam Masala 100g', 'Spices, Spices', '340, 290', '10, 10'),
  ('demo', 'PH-005', DATE '2026-10-11', 'Sea Breeze Mart', 'orders@seabreeze-mart.example', 'Karachi',
   'Herbal Shampoo 400ml, Bath Soap (4 pack)', 'Personal Care', '690, 480', '4, 6'),
  ('demo', 'PH-006', DATE '2026-11-20', 'Shifa Medical & General Store', 'shifa.store@mail.example', 'Sialkot',
   'Kashmiri Saffron 2g', 'Spices', '1800', '3');
