# Step 07 notes: Multi-Tenant MCP Servers and Databases

Live server: https://learn-mcp-step-07.abdullah6601.workers.dev/mcp
Route: GIAIC Mentor
Hours: in class 0 · at home 4 · total 4


## What I Built and How to Run It

### What I Built

I updated Stockroom's sales server so multiple companies can use the same system without seeing each other's data.

- **Two levels of data protection.** Most companies share the same database tables, but row-level security keeps their data separate. Bigger companies can have their own Neon database using their own Hyperdrive setup. The `tenants` table keeps track of which company uses which setup, and the tenant router sends requests to the right database. The tools don't need to worry about which setup a company uses. `TENANCY.md` explains the three ways to separate company data and why I chose this setup.

- **One company identity for every request.** The company is taken from the verified login token, not from information the user enters. Every time someone makes a request, the server checks if they're still a member and what role they have. This means if someone gets removed or loses admin access, they lose that access on their next request. No tool lets users enter a company ID or user ID to access data. I also added tests to make sure this applies to every tool.

- **Tools to make future updates easier.** I added `tenantKey()` to create KV keys like `org:<orgId>:settings`, and `tenantObjectName()` to name Durable Objects. I also added a `TenantEnvelope` type to carry company and user information through queues, Workflows, tasks, and events later on.

- **Company management tools.** I added:
  - `list_my_companies` to show the companies a user belongs to. To switch companies, they need to reconnect.
  - `get_company_settings` to view company settings.
  - `update_company_settings` to update settings (admins only).
  - `invite_member` to invite someone (admins only).
  - `remove_member` to remove someone (admins only).

  Company settings are saved in that company's own database and cached in Workers KV. Whenever settings are updated, the cache gets cleared. Members are identified by email instead of ID. The server doesn't send emails, so `invite_member` gives you an invite link. The invited person must open it while logged in with the email address they were invited with.

- **Tests to make sure companies can't access each other's data.** I added a test suite inside `test/tenancy/`. It tests two companies, one using the shared database and one using its own database, trying to access each other's information. The tests cover things like guessing order IDs, using fake cursors, changing company details in requests, accessing resources and KV keys, removing query filters, switching companies, and trying to access data after being removed or losing admin access. All these attempts are blocked. I also added some fake bugs to make sure the tests actually catch problems. The results are explained in `TENANCY.md`.

- **What I didn't build.** I didn't add the optional company-specific single sign-on (SSO) feature from prompt 6.

### How to Run It

First, open the `step-07-multi-tenancy` folder and run these commands:

```bash
npm install
npm run typecheck
npm test            # Needs DATABASE_URL (a Neon dev branch) in .dev.vars. Takes a few minutes.
npm run dev         # Starts the local Worker.
npm run deploy      # Deploys learn-mcp-step-07.
```

### Database Commands

These commands run database setup scripts. Each one reads its settings from an environment file that's ignored by Git.

```bash
npm run db:migrate:all -- --env-file .dev.vars.step-07   # Runs migrations for every tenant database.

npm run db:tenant -- --org <organization-id> --tier enterprise --binding HYPERDRIVE_DEDICATED_1
```

### Choices I made

- **Shared tables by default, separate databases only when needed.** This saves money and makes updates easier for small companies. The system handles which database to use automatically.

- **Check company membership on every request.** I didn't want someone who was removed from a company to keep access just because their login token was still active for up to 10 minutes.

- **Fail safely.** If the system can't find the company's database, it shows a 503 error and asks the user to try again. It never guesses which database to use.

- **Invitation links instead of emails.** Since there is no email service, I used invitation links. The email address isn't verified at this stage, so users need both the link and the matching email address. I also explained this limit in `TENANCY.md`.

### Testing in Claude and ChatGPT

- `claude.png`: Company A uses the shared database in Claude. It can see its own orders, but it gets blocked when it tries to access an order belonging to Company B.

- `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`: Company B uses its own separate database in ChatGPT. It can see its settings, company list, and create a new order.

- I also checked both Neon databases myself. Company B's new order was only saved in its separate database, while Company A's data stayed in the shared database.


## Reflection

**What I learned:** I learned that one server can handle multiple companies at the same time, as long as it gets the company info from a verified token and the database keeps each company's data separate using row-level security.

**What was hard and how I got past it:** The confusing part was that two companies were showing the same orders. I found out it was because both had the same demo data, so I added different orders for each company and checked the databases to make sure everything was working properly.

**What I will learn next on my own:** I want to understand Neon branches and Hyperdrive caching better so I can explain why query caching needs to stay turned off.