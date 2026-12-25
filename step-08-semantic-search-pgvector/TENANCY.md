# TENANCY.md: how Stockroom keeps companies apart

Status: decision and plan (step 07, prompt 2). The code is not changed yet. The results section at the end is filled in after the cross-tenant tests run.

Sources: [Neon: multitenancy](https://neon.com/docs/guides/multitenancy), [Neon plans](https://neon.com/docs/introduction/plans), and book lessons 18.9, 18.10, 18.12, 18.14 and 19.7.

## 1. The three isolation models

| | Shared schema + RLS (pool) | Schema per company (bridge) | Database / Neon project per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Every table has `org_id` and a forced RLS policy. A query that forgets its `WHERE` still sees only its own company. Strong only if every table has the policy and the role cannot bypass it. | Depends on the connection's `search_path`. A wrong or missing path reads the wrong schema. | Strongest: separate database, and on Neon a separate project with its own compute. |
| **Cost** | Lowest. A company is a few rows. | The catalog grows with every schema, and thousands strain it. | Neon scales empty projects to zero, so idle companies are cheap, but each one still costs connections, a Hyperdrive config and operations. |
| **Migrations** | Run once for everyone. | Run once per company (800 companies means 800 runs). | Run once per database, by script, and every database must stay in step. |
| **Noisy neighbours** | One company's heavy query slows the rest, so it needs per-company limits. | Same shared instance, same risk. | Each project has its own compute, so a spike stays inside it. |
| **Backups and restore** | One restore window for everyone. Restoring one company means extracting its rows. | Restoring one company means restoring the whole database. | Per-company restore with a branch restore. |
| **Compliance** | Hardest to satisfy when a customer demands separate storage or a region. | Same as shared. | Easiest: region and retention are set per project. |
| **Neon limits to plan for** | None specific. | None specific, but Neon does not recommend it for SaaS. | Projects: 100 (Free, Launch), 1,000 (Scale). Branches per project: 10 (Free, Launch), 25 (Scale). Check the plans page before promising a count. |

## 2. Decision

**Two tiers, one hidden behind a router.**

- **Shared tier (default).** Shared tables with forced row-level security (step 6). It is the cheapest and simplest option for many small distributors, and one migration run covers all of them.
- **Enterprise tier.** A dedicated Neon database for a company that has a stated reason: a compliance or data-residency contract, a size that hurts others, or its own backup window. Stockroom's large retailer is the example.
- **Rejected: schema per company.** It has the migration cost of the silo model and the isolation weakness of the pool model, and it never gives the retailer what it asked for.
- **Rejected: a dedicated database for everyone.** It multiplies migrations, Hyperdrive configs and cost for customers who gain nothing.

Rules that hold in both tiers:

1. The tier lives in a `tenants` table and is read by the tenant router. No tool, resource or prompt knows or chooses the tier, and the tier is never tool input.
2. The dedicated database keeps the same schema, the same numbered migrations, the same RLS policies and the same non-bypass connector role. Its RLS stays on as a second guard.
3. The Worker reaches every database only through Hyperdrive, with query caching off. One Hyperdrive config per database.
4. A migration script applies every pending migration to the shared database and to every dedicated one, so no database falls behind.

## 3. Where the server touches company data, and how each gets the tenant context

Today the company comes from the verified token (`ORG_CLAIM`), is turned into an `Identity` by `resolveIdentity` in `src/auth/identity.ts`, and reaches data only through `forTenant` in `src/db/tenant.ts`. Step 7 turns that into one tenant module and one router.

| Place | Today | Change |
| --- | --- | --- |
| `/mcp` request entry (`src/index.ts`) | Verifies the token, checks membership, builds the identity | Builds one `TenantContext { orgId, userId, role, tier }` here, once per request. Membership and role are re-read from the database every request. |
| Tools: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order` | Call `forTenant({ orgId })` | Receive the tenant context. The router picks the database from the tier, then runs the same RLS transaction. No tool imports the driver or reads the tier. |
| Tool `list_company_members` | Reads the Better Auth member table for the caller's company, admin only | Keeps admin-only, takes the company from the context. |
| New tools: `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` | Do not exist | Admin checks use the current role from the database. None takes an `org_id` or `user_id`. |
| Resources and prompts | None registered yet | When added, they get the same context and the same router. Resource URIs are never built from user input to name another company. |
| Postgres: `tenants` table | Does not exist | Added, mapping `org_id` to tier and database binding. Reading it must not depend on the caller's tenant (a router lookup, not company data). |
| Postgres: RLS | Forced on every business table, policy on `app.tenant_id` | Unchanged. Applied to the dedicated database too. A settings table gets the same policy. |
| Hyperdrive | One binding for the shared database | One binding per dedicated database, named in the `tenants` table. |
| Workers KV | Not used in this step | Settings cache under `tenantKey(ctx, "settings")` = `org:<orgId>:settings`, cleared on update. |
| Durable Objects, Queues, Workflows, tasks, events (steps 11 to 15) | Not yet | `tenantObjectName(ctx)` and a `TenantEnvelope { orgId, userId, requestId }`, with unit tests now so later steps reuse them. |
| Logs (`console.log` in `index.ts`, `errors.ts`, `client.ts`) | Log the event, method, tool and error | Add `orgId`, `userId`, tool and outcome fields from the context. Never log tokens, inputs or results. |
| D1 auth database | Users, sessions, members, organizations | Members change through the tools that check the caller's admin role. Removing a member takes effect on the next call. |
| Invitations | Not implemented | The tools write through Better Auth's adapter inside the tenant context, because the plugin endpoints expect a browser session. See section 5. |
| Single sign-on (optional) | Not implemented | Link one company's OIDC provider to its organization. |

## 4. How a request flows

1. The token is verified (signature, issuer, audience, expiry, scope). The company is the one chosen when the user connected.
2. The tenant module re-checks membership and reads the current role. A removed user gets a refusal, and a demoted admin loses admin tools, on the very next call.
3. The router looks up the tier for that company and returns the shared or the dedicated database.
4. The tool runs in one transaction that sets `app.tenant_id` for that transaction only.
5. The log line carries the company, the user, the tool and the outcome.

There is no switch-company tool. A person in two companies reconnects and picks the other one at sign-in, and `list_my_companies` only says so.

## 5. Limits, written down on purpose

- **Invitations send no email.** The server has no mail service in this step, so `invite_member` returns a link (`/accept-invitation?id=<invitation id>`) that the admin passes to the person. Accepting needs both things: the link (its ID is long and random) and a signed-in account whose email address is the one invited. Anyone else is refused.
- **Email addresses are not verified.** Nothing is sent, so nobody can prove they own an address. That is why the link matters: someone who signs up with an invited address still cannot join without the link. If the link leaks to someone who then registers the invited address first, they can join. A production server sends the link by email and verifies the address (a later hardening step). Invitations expire after 7 days and each works once.
- **People are named by email, never by ID.** `invite_member` and `remove_member` take an email address. No tool takes a company or user ID. A removal answers the same for "no such person" and "not in your company", so it does not reveal who has an account elsewhere. An admin cannot remove themselves or the company's last admin.
- **Settings** live in the company's own database (shared or dedicated) with forced RLS, cached in Workers KV under `org:<orgId>:settings`, and the cache entry is deleted on every update.
- **Roles.** The `owner` role is treated as admin, as in step 4.
- **Closing a company** has to reach every store: stop new sign-ins, delete its consent records and refresh tokens, wait out the last token's lifetime, then delete its data in Neon (the dedicated database too), its KV keys under `org:<orgId>:` and any Durable Objects, and record it in the audit log. Deleting only the D1 organization row is not enough.
- **Row-level security does not cover** caches, logs, keys and background work, which is why the helpers in section 3 exist.

## 6. Test plan (`test/tenancy/`)

Two companies, one shared-tier and one dedicated-tier. As company A, try to reach company B through:

1. Guessed order IDs, through each tool.
2. Resource URIs and other names (when resources exist).
3. KV keys, by reading B's settings key.
4. A tool whose `WHERE org_id` is removed, where RLS must still block it.
5. A reconnect or switch to a company the user does not belong to.
6. Access after removal and after demotion.
7. A tool argument that names another company, which must be rejected because no tool accepts one.

Every attempt must fail. To prove the suite can catch a leak, plant a bug (a tool with its `WHERE` and its tenant setting removed) and confirm the suite fails on it, then remove the bug.

## 7. Test results

Run with `npm test` on 2026-12-19 against real Neon databases (a throwaway shared database and a second throwaway "dedicated" database, both migrated with every numbered migration): **10 test files, 133 tests, all passing** (about 8 minutes, because every call crosses the network to Neon).

The cross-tenant suite is `test/tenancy/cross-tenant.test.ts` (19 tests). It builds two real companies through the real OAuth sign-in, one **shared-tier** and one **dedicated-tier** (its own database, its own Hyperdrive binding), each with the demo data and one secret order carrying a unique marker. Each attack runs in both directions (shared attacking dedicated, dedicated attacking shared) and passes only if the attacker never receives the victim's marker, order number or company ID.

| Attempt | Result |
| --- | --- |
| Every tool called normally (all questions, all comparisons, orders, summaries, settings, members, companies) | No secret of the other company returned. Control: the same search finds the attacker's own secret. |
| Guessed order IDs: paging through every order, and forged cursors for IDs 1 to 999999999 | Only the attacker's own orders. |
| An argument naming the victim's real company or user ID (`org_id`, `company`, `user_id`, `userId`) sent to all 12 tools | Refused every time. |
| Resource URIs and prompts (`resources/read` for guessed orders, notes, files, `ui://`; `prompts/get`) | The server registers none, so all are refused. |
| KV: both companies' settings, the key list, and a key part that smuggles in the other company's prefix | Each company reads only its own `org:<orgId>:settings`; the helper throws on the smuggled part. |
| A query with its `WHERE` removed, as the Worker's own database role, in both databases with both companies' rows in each | `SELECT` returns only the caller's rows on every business table; `UPDATE` and `DELETE` on sales data are refused (no right); an `UPDATE` with no `WHERE` on `company_settings` changes only the caller's row; an `INSERT` for the other company is refused by `WITH CHECK`; naming no company sees nothing. |
| Switching to a company the user doesn't belong to | No tool can switch; the sign-in's set-active refuses; a token edited to name the other company is refused (401). |
| Access after removal, in both tiers | A removed member's next call is refused (401) and their refresh fails (400). |
| Access after demotion, in both tiers | A demoted admin gets a 403-style error from the admin tools on the next call, with the same token. |

**Planted-bug checks (the suite can fail).** (1) A table that ignores the company (a copy of every company's orders with no policy) is caught by the same "every row is mine" check. (2) A reply containing the other company's order number makes the marker search throw. A suite that has never failed proves little, so these show it can.

Other checks that run in the same `npm test`: the data matrix and hardening suites from step 6 (policies, `TRUNCATE`, planted RLS bugs), the tenant router and `tenants` table tests, and the tenant helper and "no tool takes a company or user ID" tests.

**What the first runs found.** Two things were gaps, not test mistakes. The owner role on Neon skips row-level security, so any check run as the owner must name the company itself. And reading the company's route could throw outside any tool's error handling, so `/mcp` now answers a clean 503 "try again" and never guesses a database.

**Not covered here.** Queues, Workflows, tasks and events do not exist yet (steps 12 to 15), so the tenant envelope is unit-tested but not yet exercised. Per-company single sign-on (the optional prompt 6) was not built.
