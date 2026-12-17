# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.abdullah6601.workers.dev/mcp
Route: GIAIC Mentor
Hours: in class 0 · at home 5 · total 5

## What I built and how to run it

In Step 5, I replaced my server's notes, which were stored in Workers KV, with a proper sales database using Neon Postgres. I started with a messy spreadsheet containing one year's worth of sales, where customer and product information was repeated in every order row. I used this spreadsheet to explain problems like update, insert and delete anomalies. After that, I organized the data step by step using 1NF, 2NF and 3NF until I had five separate tables: customers, categories, products, orders and order_items. I made sure every table included the company's org_id in its primary and foreign keys to prevent data from different companies from getting mixed up. I also kept unit_price in the order_items table so that previous orders would always show the original price the customer paid. After setting up the database, I created three read-only MCP tools. The first, describe_schema, explains how the database is structured. The second, answer_business_question, answers ten fixed questions using parameters. The third, compare_designs, explains the problems with using the original flat spreadsheet. I made sure the AI model cannot write or run its own SQL queries, and the company is always identified through the signed-in user's token. To run everything, I used npm run db:migrate to apply the migrations to the Neon branch in .dev.vars, npm run db:seed -- --org <id> to copy the demo sales data into my company, and npm test to run tests using a temporary database that gets created and deleted automatically. Finally, I deployed the project using npx cf deploy --secrets-file .dev.vars.step-05 to learn-mcp-step-05.abdullah6601.workers.dev/mcp, where I tested it using both Claude and ChatGPT.

Commands so far:

- `npm run db:migrate` applies `db/migrations/*.sql` in order to the branch in `.dev.vars` (my **dev** branch). Add `-- --env-file .dev.vars.step-05` for the step-05 branch.
- `npm run db:seed -- --org <organization id>` copies the demo company's sales into my own company.
- `db/queries/flat-sales-anomalies.sql` holds the anomaly queries. Every change in it is rolled back.

## My decisions

### 1. Pooling and use a direct connection:
It is the decision to do because direct connection is enough for it. As Neon also recommends this to avoid double pooling and connection-management issues.
### 2. Deploy with --secrets-file:
I deploy it with secrets file as the remote MCP Server runs with secrets.
### 3. Fixed questions, never SQL from the model: 
Because what model reads and writes can't be controlled, so running SQL based on question protect the database.

## Normalizing the flat sales sheet: 1NF, 2NF and 3NF

### The starting point: `staging.flat_sales` (migration 0001)

The demo company's year of sales (Dec 2025 to Nov 2026) as one spreadsheet. It has one row per order line, 1,076 rows, 426 orders, 24 customers and 28 products. The customer's name, email and city and the product's name, category and price are typed again on every row.

It has all three anomalies (`db/queries/flat-sales-anomalies.sql`):

| Anomaly | What the query showed |
|---|---|
| Already there | Margalla Mart has two cities (Rawalpindi / Islamabad). Al-Noor has two emails, because of a `.exmaple` typo. |
| **Update** | Al-Noor's email sits on **231 rows**. Changing it on the latest order only left **3 emails** for one customer. |
| **Insert** | A new product with no sale yet can't be added: `null value in column "order_no" violates not-null constraint`. The fake-order workaround adds a sale and a customer that don't exist (426 → 427 orders, 24 → 25 customers). |
| **Delete** | Cancelling PH-006, Shifa's only order, deleted everything we knew about **Shifa** and about **Kashmiri Saffron 2g**. |

### First normal form (migration 0002 → `staging.sales_1nf`)

**Rule:** every cell holds one value of the column's type, and every row has a key.

**What broke it:**
- `product_name`, `product_category`, `unit_price` and `quantity` hold lists on PH-001 to PH-005, for example `'Green Tea 30 bags, Honey 500g'` with `'380, 1350'` and `'5, 2'`.
- `unit_price` and `quantity` are text, so `SUM(unit_price * quantity)` failed with `invalid input syntax for type numeric: "380, 1350"`.
- The only key is a spreadsheet row number.

**Fix:**
- Split each list into one row per product, with `unnest()` walking the four lists side by side. PH-003 lists 3 products under the single category "Cleaning", so that category applies to all of them.
- Use real types: `numeric(12,2)` for price and `integer` for quantity, with `CHECK (quantity > 0)` and `CHECK (unit_price >= 0)`.
- Key: **(org_id, order_no, product_name)**.

**Result:** 1,076 rows became **1,082** lines.

### Second normal form (migration 0003 → `orders_2nf`, `products_2nf`, `order_lines_2nf`)

**Rule:** the table is in 1NF, and every non-key column depends on the **whole** key, not on part of it.

**What broke it** (key = `org_id, order_no, product_name`):
- `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on `order_no`.
- `product_category` depends only on `product_name`.
- Only `quantity` and `unit_price` need the whole key.

**Fix:** each partial dependency moves to a table keyed by the part it depends on:
- `orders_2nf (org_id, order_no)` has 426 rows.
- `products_2nf (org_id, product_name)` has 28 rows, and adds `list_price`, the latest price.
- `order_lines_2nf (org_id, order_no, product_name)` has 1,082 rows, with foreign keys to both.

### Third normal form (migration 0004 → the real tables)

**Rule:** the table is in 2NF, and no non-key column depends on another non-key column.

**What broke it:**
- In `orders_2nf`, `customer_email` and `customer_city` depend on `customer_name`, not on the order. That's a transitive dependency: `order_no → customer_name → email, city`. It's why Al-Noor still had two emails and Margalla two cities.
- `products_2nf.product_category` is not strictly a 3NF break. It still got its own table, because a category is something the business manages: renaming one would otherwise touch every product, and a typo would make a new category.

**Fix:** `customers` and `categories` get their own tables, and `orders` and `products` point at them. The sheet disagreed with itself, so I decided once which value is true:
- **email:** the one used on most orders, so Al-Noor's typo loses.
- **city:** the one on the latest order, so Margalla Mart is in Islamabad.

**Final tables:** 9 categories, 24 customers, 28 products, 426 orders and 1,082 order_items. Revenue is **6,794,357 PKR** in both 1NF and 3NF, so nothing was lost.

### The company in every key (book lesson 19.7)

- Every row has `org_id`, the company (organization) from step 4's sign-in.
- **Primary keys:** `(org_id, category_id)`, `(org_id, customer_id)`, `(org_id, product_id)`, `(org_id, order_id)` and `(org_id, order_id, product_id)`.
- **Foreign keys:** they include `org_id`, for example `orders (org_id, customer_id) → customers (org_id, customer_id)`. A row can only point at a row of the **same company**. Tested: an order of `demo` pointing at another company's customer was rejected with `violates foreign key constraint "orders_org_id_customer_id_fkey"`.
- **UNIQUE** per company: category name, customer email, product name and order number.
- **CHECK:** names aren't blank, emails look like emails, `quantity > 0`, prices `>= 0`, and dates are after 2000.
- The demo data belongs to `org_id = 'demo'`. The server never takes a company ID from a tool's input: it comes from the verified token.

### The copy we keep on purpose: `order_items.unit_price`

By 3NF, a price is a fact about the product, so it should live only in `products.list_price`. But the price on an order line is a **different fact**: what that customer agreed to pay on that day.

Tea and cooking oil went up 8% on 1 July. Danedar Black Tea's `list_price` is now 1,782, while its order lines show 1,650 (before July) and 1,782 (after). If lines looked the price up from `products`, every January invoice and last year's revenue would change when the catalog price changes.

So each line keeps the price it was sold at, copied when the order is made and never updated.

### The anomalies, after normalizing

- **Update:** Al-Noor's email is now one row in `customers`, so it's changed in one place.
- **Insert:** a new product (Desi Ghee 1kg) can be added with no order.
- **Delete:** deleting PH-006 now removes only that order and its lines. Shifa and Kashmiri Saffron stay. A customer with orders, or a product that has been sold, can't be deleted (the foreign keys `RESTRICT`).

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has lines"
    products   ||--o{ order_items : "sold as"

    categories {
        text   org_id PK
        bigint category_id PK
        text   name "UNIQUE per org"
    }
    customers {
        text   org_id PK
        bigint customer_id PK
        text   name
        text   email "UNIQUE per org, CHECK format"
        text   city
    }
    products {
        text    org_id PK, FK
        bigint  product_id PK
        bigint  category_id FK
        text    name "UNIQUE per org"
        numeric list_price "price today, CHECK >= 0"
    }
    orders {
        text   org_id PK, FK
        bigint order_id PK
        text   order_no "UNIQUE per org"
        bigint customer_id FK
        date   order_date
    }
    order_items {
        text    org_id PK, FK
        bigint  order_id PK, FK
        bigint  product_id PK, FK
        integer quantity "CHECK > 0"
        numeric unit_price "copy on purpose: price when sold"
    }
```

Every foreign key includes `org_id`: `products (org_id, category_id)`, `orders (org_id, customer_id)`, `order_items (org_id, order_id)` and `order_items (org_id, product_id)`.

## Practice

Practice: 1 C, 2 A, 3 B, 4 B, 5 A, 6 C, 7 C, 8 D, 9 B, 10 C, 11 C, 12 D, 13 B, 14 B, 15 A

## Reflection

- What I learned:
I learned in this step how to migrate data to the database, importance of setting database instead of KV, why not to give Model to write SQL.
- What was hard, and how I got past it:
The Hard thing was to write the tools and tests of it especially but me and my claude keep itervene and got passsed it.
- What I will learn next on my own:
I will learn Database Designs.