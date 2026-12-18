# Step 06 notes: Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security

Live server: https://learn-mcp-step-06.abdullah6601.workers.dev/mcp
Route: <Semester edition / On my own / FDE Hackathon: keep one>
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

### What I built

I made Stockroom's sales server ready for production. It connects to Neon through Cloudflare Hyperdrive using a limited role called `stockroom_connector`. This role can't change the database structure or bypass row-level security.

Every table has forced row-level security to keep each company's data separate. I also made sure every tool runs through `forTenant`, which sets the company for each transaction only.

I added three tools:
- `list_orders` – to view and filter orders with cursor paging.
- `get_sales_summary` – to check sales by month, product or customer.
- `create_order` – to create new orders using the product's listed price.

### How to run it

First, open the `step-06-neon-production` folder and run these commands:

```bash
npm install
npm run db:migrate
npm run db:connector
npm run dev
npm test
```

### My decisions

- **Using Hyperdrive instead of a direct connection:** A Worker can open a new database connection for every request, which can cause problems for Neon. Hyperdrive solves this by reusing and pooling connections. I also turned query caching off because if the cache doesn't know which company the data belongs to, it could show one company's data to another company.

- **Creating a separate connector role:** I made a separate role called `stockroom_connector` so the Worker never uses the database owner role. I created it through a SQL migration with `NOBYPASSRLS` because a role created in the Neon console gets `BYPASSRLS`, which can skip all security policies.

- **Using row-level security as extra protection:** I forced row-level security on every business table. This means that even if a query forgets to include the `org_id` filter, it still can't access another company's data.

- **Using forTenant to set the company for each transaction:** I used `set_config(..., true)` to set the company for each transaction. This makes sure a pooled database connection doesn't accidentally carry one company's settings over to the next request.

## Which check catches which bug

The planted bugs live in `test/matrix.test.ts`. Each is planted on purpose, must be caught, and is rolled back or kept out of the real code.

| Planted bug | Data matrix (`findLeaks`) | Query check | Why |
| --- | --- | --- | --- |
| A policy whose `WITH CHECK` is `true` | **Catches it**: it tries to write an order for another company and the database accepts it | no | The matrix acts as one company and tries to write another's row. A policy that checks nothing lets it through. |
| A query outside `forTenant` (the company set for the session, not the transaction) | **Catches it**: a call that names no company still sees the last company's rows | no | The matrix reuses one connection for every call, the way a pool does, and asks what an unnamed company can see. |
| A tool query with no `org_id` in its `WHERE` clause | **Cannot catch it**: row-level security still hides the other company's rows, so the result looks right | **Catches it**: it runs every tool query as the owner, where row-level security does not apply, and finds the other company's rows | The policies are a second guard. The first guard (the `WHERE org_id`) can be missing without anything visibly failing, so only a check of the query itself can see it. |

The query check needs an owner that skips row-level security (Neon's owner role does, and so does a local superuser).

## Practice

Practice: <1 _, 2 _, 3 _, ... your fifteen answers, written before you opened the key>

## Reflection

### What I learned

I learned that the database can keep each company's data separate on its own. Even if a query forgets to add the `org_id` filter, row-level security makes sure it can't access another company's data.

### What was hard and how I fixed it

My first Hyperdrive deployment failed because the Worker wasn't created yet, so I couldn't add a secret to it. I fixed this by deploying it once using a secrets file. I also got an error because the Neon branch name `dev` was already taken, so I changed it to `step-06-dev`.

### What I want to learn next

I want to learn how to detect missing `org_id` filters automatically in CI and understand how Hyperdrive's connection pooling works when there is a lot of traffic.
