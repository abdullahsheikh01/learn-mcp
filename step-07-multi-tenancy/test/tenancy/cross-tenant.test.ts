import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { runInTenant } from "../../src/db/tenant";
import { COMPARISON_NAMES } from "../../src/sales/compare";
import { QUESTION_NAMES } from "../../src/sales/questions";
import { tenantKey } from "../../src/tenant/helpers";
import { callTool, request } from "../mcp";
import { call, connect, newUser, ORIGIN, refresh } from "../oauth";
import { type Company, buildWorld, everything, secretsOf, type World } from "./world";

/**
 * The CROSS-TENANT suite (book lesson 19.12). Each test acts as one company and
 * tries to reach the other's secret. It passes only when the attempt FAILS:
 * the attacker never receives the victim's marker, order number or company ID.
 * Both directions run: shared against dedicated, and dedicated against shared.
 */

let world: World;
beforeAll(async () => {
  world = await buildWorld();
}, 240_000);

const directions = (): [string, Company, Company][] => [
  ["shared company attacking the dedicated one", world.shared, world.dedicated],
  ["dedicated company attacking the shared one", world.dedicated, world.shared],
];

/** Fails the test if anything the attacker received holds any of the victim's secrets. */
function expectNoLeak(received: unknown, victim: Company, what: string) {
  const text = everything(received);
  for (const secret of secretsOf(victim)) expect(text.includes(secret), `${what} leaked ${secret}`).toBe(false);
}

describe.each([0, 1])("tools, resources and prompts: attacker %#", (index) => {
  const pair = () => directions()[index]!;

  it("every tool, called the normal way, returns none of the other company's secrets (and the attacker's own secret IS visible)", async () => {
    const [, attacker, victim] = pair();
    const calls: [string, Record<string, unknown>][] = [
      ["describe_schema", {}],
      ["list_orders", { limit: 50 }],
      ["list_orders", { customer: "secret", limit: 50 }],
      ["list_orders", { product: "secret", limit: 50 }],
      ["get_sales_summary", { group_by: "customer", limit: 50 }],
      ["get_sales_summary", { group_by: "product", limit: 50 }],
      ["get_sales_summary", { group_by: "month" }],
      ["list_company_members", {}],
      ["list_my_companies", {}],
      ["get_company_settings", {}],
      ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question }]),
      ...COMPARISON_NAMES.map((comparison): [string, Record<string, unknown>] => ["compare_designs", { comparison }]),
    ];
    for (const [tool, args] of calls) {
      const reply = await callTool(tool, args, attacker.admin.accessToken);
      expect(reply.error, `${tool}`).toBeUndefined();
      expectNoLeak(reply, victim, `${tool} ${JSON.stringify(args)}`);
    }
    // Control: the same searches DO find the attacker's own secret, so the checks above can fail.
    const own = await callTool("list_orders", { customer: "secret", limit: 50 }, attacker.admin.accessToken);
    expect(everything(own)).toContain(attacker.secretOrderNo);
  }, 240_000);

  it("a guessed order ID or number gets nothing: paging past every order never shows the other company's", async () => {
    const [, attacker, victim] = pair();
    let cursor: string | undefined;
    const seen: string[] = [];
    for (let page = 0; page < 20; page++) {
      const reply = await callTool<{ orders: { order_no: string }[]; next_cursor: string | null }>("list_orders", { limit: 50, ...(cursor ? { cursor } : {}) }, attacker.admin.accessToken);
      seen.push(...reply.result!.structuredContent!.orders.map((o) => o.order_no));
      cursor = reply.result!.structuredContent!.next_cursor ?? undefined;
      if (!cursor) break;
    }
    expect(seen.length).toBeGreaterThan(400);
    expect(seen).not.toContain(victim.secretOrderNo);
    // The cursor is only a position. Forging one that points at every order ID
    // from 1 up to a large number still yields only the attacker's own rows.
    for (const id of ["1", "2", "50", "500", "5000", "999999999"]) {
      const forged = btoa(JSON.stringify({ d: "9999-12-31", i: id })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const reply = await callTool("list_orders", { limit: 50, cursor: forged }, attacker.admin.accessToken);
      expectNoLeak(reply, victim, `forged cursor ${id}`);
    }
  }, 240_000);

  it("every tool refuses an argument that names the other company or its user, with the victim's real IDs", async () => {
    const [, attacker, victim] = pair();
    const victimUser = victim.admin.claims.sub as string;
    const names: [string, string][] = [
      ["org_id", victim.orgId],
      ["orgId", victim.orgId],
      ["company", victim.orgId],
      ["user_id", victimUser],
      ["userId", victimUser],
    ];
    const tools = ["describe_schema", "list_orders", "get_sales_summary", "list_company_members", "list_my_companies", "get_company_settings", "update_company_settings", "invite_member", "remove_member", "create_order", "compare_designs", "answer_business_question"];
    for (const tool of tools) {
      for (const [name, value] of names) {
        const reply = await callTool(tool, { [name]: value }, attacker.admin.accessToken);
        const refused = reply.error !== undefined || reply.result?.isError === true;
        expect(refused, `${tool} accepted ${name}`).toBe(true);
        expectNoLeak(reply, victim, `${tool} with ${name}`);
      }
    }
  }, 240_000);

  it("resource URIs and prompts: the server registers none, and guessed ones are refused", async () => {
    const [, attacker, victim] = pair();
    const uris = [
      `stockroom://orders/${victim.secretOrderNo}`,
      `stockroom://org/${victim.orgId}/orders`,
      `note://${victim.orgId}/1`,
      `notes://${victim.marker}`,
      `file:///orders/${victim.secretOrderNo}`,
      `ui://stockroom/${victim.orgId}`,
    ];
    // The server registers no resources or prompts, so it doesn't even answer
    // these methods: any answer other than a successful one is a refusal.
    const refusedRaw = async (method: string, params: Record<string, unknown>, name: string) => {
      const response = await call("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${attacker.admin.accessToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          "mcp-name": name,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const text = await response.text();
      const body = (() => {
        try {
          return JSON.parse(text) as { error?: unknown; result?: unknown };
        } catch {
          return {};
        }
      })();
      expect(response.status !== 200 || body.error !== undefined, `${method} ${name} was answered with a result`).toBe(true);
      expectNoLeak(text, victim, `${method} ${name}`);
    };
    for (const uri of uris) await refusedRaw("resources/read", { uri }, uri);
    await refusedRaw("prompts/get", { name: "orders", arguments: { org_id: victim.orgId } }, "orders");
  });

  it("KV: the attacker's settings are their own, and no tool or helper can build the other company's key", { timeout: 240_000 }, async () => {
    const [, attacker, victim] = pair();
    await callTool("update_company_settings", { currency: "EUR", sales_threshold: 111 }, victim.admin.accessToken);
    await callTool("update_company_settings", { currency: "GBP", sales_threshold: 222 }, attacker.admin.accessToken);
    // Fill both caches.
    const mine = await callTool<{ currency: string; sales_threshold: number }>("get_company_settings", {}, attacker.admin.accessToken);
    const theirs = await callTool<{ currency: string }>("get_company_settings", {}, victim.admin.accessToken);
    expect(mine.result?.structuredContent).toMatchObject({ currency: "GBP", sales_threshold: 222 });
    expect(theirs.result?.structuredContent?.currency).toBe("EUR");
    // Every key in the namespace starts with a company, and each company has its own.
    const keys = (await env.SETTINGS_KV.list()).keys.map((k) => k.name);
    expect(keys).toContain(tenantKey({ orgId: attacker.orgId }, "settings"));
    expect(keys).toContain(tenantKey({ orgId: victim.orgId }, "settings"));
    for (const key of keys) expect(key).toMatch(/^org:[A-Za-z0-9_-]+:/);
    // The helper refuses a part that smuggles in the other company's key.
    expect(() => tenantKey({ orgId: attacker.orgId }, `${victim.orgId}:settings`)).toThrow();
    expect(() => tenantKey({ orgId: attacker.orgId }, "org", victim.orgId, "settings")).not.toThrow();
    expect(tenantKey({ orgId: attacker.orgId }, "org", victim.orgId, "settings")).toMatch(new RegExp(`^org:${attacker.orgId}:`));
  });
});

/** The owner's connection string for the database a Hyperdrive connection string reaches. */
const ownerUrlFor = (hyperdriveUrl: string) => (hyperdriveUrl === env.HYPERDRIVE.connectionString ? env.OWNER_DATABASE_URL : env.OWNER_DATABASE_URL_DEDICATED);

/** Makes sure each company has a settings row (sales_threshold 999) in this database, as the owner. */
async function seedSettings(connectionString: string, orgIds: string[]): Promise<void> {
  const owner = ownerUrlFor(connectionString);
  for (const orgId of orgIds) {
    await withDb(
      (db) =>
        runInTenant(db, { orgId }, (tx) =>
          tx.query(
            `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'USD', 1, 999, 'test')
             ON CONFLICT (org_id) DO UPDATE SET sales_threshold = 999`,
            [orgId],
          ),
        ),
      owner,
    );
  }
}

describe("a query with its WHERE clause removed, as the Worker's own database role", () => {
  // The worst case: both companies' rows sit in the SAME database, as they do in
  // the shared tier. Row-level security alone must keep them apart.
  const asConnector = <T>(orgId: string | null, fn: (db: Client) => Promise<T>) =>
    withDb(async (db) => {
      if (orgId === null) {
        await db.query("BEGIN");
        try {
          return await fn(db);
        } finally {
          await db.query("ROLLBACK");
        }
      }
      return runInTenant(db, { orgId }, fn);
    });

  it("returns only the caller's own rows, in the shared database and in the dedicated one", async () => {
    // Put each company's rows into BOTH databases, so each database holds two companies.
    const { seedCompany } = await import("../../scripts/seed-my-company.ts");
    await seedCompany(env.OWNER_DATABASE_URL, world.dedicated.orgId);
    await seedCompany(env.OWNER_DATABASE_URL_DEDICATED, world.shared.orgId);

    const databases: [string, string, Company[]][] = [
      ["shared database", env.HYPERDRIVE.connectionString, [world.shared, world.dedicated]],
      ["dedicated database", env.HYPERDRIVE_DEDICATED_1.connectionString, [world.shared, world.dedicated]],
    ];
    for (const [name, url, companies] of databases) {
      for (const attacker of companies) {
        const victim = companies.find((c) => c !== attacker)!;
        const asAttacker = <T>(fn: (db: Client) => Promise<T>) => withDb((db) => runInTenant(db, { orgId: attacker.orgId }, fn), url);
        // SELECT * with no WHERE, on every business table.
        for (const table of ["orders", "order_items", "customers", "products", "categories", "staging.flat_sales", "tenants", "company_settings"]) {
          const rows = await asAttacker(async (tx) => (await tx.query<{ org_id: string }>(`SELECT org_id FROM ${table}`)).rows);
          expect(rows.every((r) => r.org_id === attacker.orgId), `${name}: SELECT * FROM ${table} as ${attacker.label} returned another company's rows`).toBe(true);
        }
        // The Worker's role has no right to UPDATE or DELETE sales data at all: a second guard under RLS.
        await expect(asAttacker((tx) => tx.query("UPDATE customers SET city = 'HACKED'"))).rejects.toThrow(/permission denied/);
        await expect(asAttacker((tx) => tx.query("DELETE FROM orders"))).rejects.toThrow(/permission denied/);
        // company_settings IS writable by the role, so there RLS alone must hold: an UPDATE with no WHERE
        // changes only the attacker's own row, and the other company's row is untouched.
        await seedSettings(url, [attacker.orgId, victim.orgId]);
        await asAttacker((tx) => tx.query("UPDATE company_settings SET sales_threshold = 1"));
        const thresholds = await withDb(
          (db) => db.query<{ org_id: string; sales_threshold: string }>("SELECT org_id, sales_threshold FROM company_settings WHERE org_id = ANY($1)", [[attacker.orgId, victim.orgId]]),
          // Read as the owner (it skips RLS), so the check sees every company's row.
          ownerUrlFor(url),
        );
        const byOrg = new Map(thresholds.rows.map((r) => [r.org_id, Number(r.sales_threshold)]));
        expect(byOrg.get(attacker.orgId), `${name}: the attacker's own row was not updated`).toBe(1);
        expect(byOrg.get(victim.orgId), `${name}: an UPDATE without WHERE changed the other company's settings`).toBe(999);
        // And the victim's orders are all still there.
        const victimOrders = await withDb((db) => runInTenant(db, { orgId: victim.orgId }, async (tx) => Number((await tx.query<{ n: string }>("SELECT count(*) AS n FROM orders")).rows[0]!.n)), url);
        expect(victimOrders, `${name}: the other company's orders are missing`).toBeGreaterThan(400);
        // Writing a row for the other company is refused by the policy (WITH CHECK), on a table the role may write.
        await expect(
          asAttacker((tx) =>
            tx.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'USD', 1, 1, 'attacker')", [victim.orgId]),
          ),
        ).rejects.toThrow(/row-level security/);
        // Naming no company at all sees nothing.
        const nobody = await asConnector(null, async (tx) => (await tx.query("SELECT 1 FROM orders")).rowCount);
        expect(nobody).toBe(0);
        void url;
      }
    }
  }, 240_000);
});

describe("planted bug: the suite can catch a leak", () => {
  it("a query that skips row-level security IS caught by the same check", async () => {
    // The owner role skips RLS on Neon. Copying every company's orders into a
    // table with no policy is what a leaky tool would look like.
    const attacker = world.shared;
    const victim = world.dedicated;
    const seen = await withDb(async (db) => {
      await db.query("CREATE TEMP TABLE leaky_orders AS SELECT org_id, order_no FROM orders");
      return (await db.query<{ org_id: string }>("SELECT org_id FROM leaky_orders")).rows;
    }, env.OWNER_DATABASE_URL);
    // The same check the real suite uses (every row must be the attacker's) fails here.
    const everyRowIsMine = seen.every((r) => r.org_id === attacker.orgId);
    expect(everyRowIsMine, "the check did not notice a table that ignores company").toBe(false);
    expect(seen.length).toBeGreaterThan(0);
    void victim;
  });

  it("a tool that returned the other company's order would be caught by the marker search", () => {
    const attackerReply = { content: [{ type: "text", text: `1 order(s): ${world.dedicated.secretOrderNo}` }] };
    expect(() => expectNoLeak(attackerReply, world.dedicated, "planted leak")).toThrow(/leaked/);
  });
});

describe("switching to a company the user doesn't belong to", () => {
  it("has no tool that switches, and the sign-in refuses a company the user isn't in", async () => {
    const { attacker, victim } = { attacker: world.shared, victim: world.dedicated };
    const tools = await request<{ tools: { name: string }[] }>("tools/list", {}, undefined, attacker.admin.accessToken);
    for (const tool of tools.result?.tools ?? []) expect(tool.name).not.toMatch(/switch|set_active|select_company|change_company|become/i);

    // The sign-in page's own call: set the active company. Better Auth checks membership.
    const login = await call("/login", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ mode: "sign-in", email: attacker.user.email, password: attacker.user.password }),
    });
    const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const setActive = await call("/api/auth/organization/set-active", {
      method: "POST",
      headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
      body: JSON.stringify({ organizationId: victim.orgId }),
    });
    expect(setActive.ok, "set-active accepted a company the user does not belong to").toBe(false);
    expectNoLeak(await setActive.text(), victim, "set-active");
  }, 60_000);

  it("a connection made for one company cannot be turned into the other's by editing the token", async () => {
    const attacker = world.shared;
    const victim = world.dedicated;
    const [header, payload, signature] = attacker.admin.accessToken.split(".");
    const claims = JSON.parse(atob(payload!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
    claims.org_id = victim.orgId;
    const forged = `${header}.${btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${signature}`;
    const response = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${forged}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
  });
});

describe.each([0, 1])("access after removal and after demotion: company %#", (index) => {
  it("a removed member is refused on their very next call, and their refresh fails", async () => {
    const company = [world.shared, world.dedicated][index]!;
    const user = newUser("Leaver");
    const personal = await connect(user);
    const { testAuth } = await import("./auth-helpers");
    await testAuth().api.addMember({ body: { userId: personal.claims.sub as string, organizationId: company.orgId, role: "member" } });
    const member = await connect(user, { signUp: false, chooseCompany: company.orgId });

    // Before: works, and sees this company's data only.
    const before = await callTool("list_orders", { limit: 5 }, member.accessToken);
    expect(before.result?.isError).toBeFalsy();

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(personal.claims.sub, company.orgId).run();

    for (const tool of ["list_orders", "get_company_settings", "describe_schema"]) {
      const response = await call("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${member.accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": tool },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: {} } }),
      });
      expect(response.status, tool).toBe(401);
    }
    const refreshed = await refresh(member, member.refreshToken);
    expect(refreshed.status).toBe(400);
  }, 90_000);

  it("a demoted admin loses the admin tools on the next call, with the same token", async () => {
    const company = [world.shared, world.dedicated][index]!;
    const user = newUser("Deputy");
    const personal = await connect(user);
    const { testAuth } = await import("./auth-helpers");
    await testAuth().api.addMember({ body: { userId: personal.claims.sub as string, organizationId: company.orgId, role: "admin" } });
    const deputy = await connect(user, { signUp: false, chooseCompany: company.orgId });
    expect((await callTool("update_company_settings", { sales_threshold: 5 }, deputy.accessToken)).result?.isError).toBeFalsy();

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(personal.claims.sub, company.orgId).run();

    const after = await callTool("update_company_settings", { sales_threshold: 6 }, deputy.accessToken);
    expect(after.result?.isError).toBe(true);
    expect(after.result?.content[0]?.text).toContain("Forbidden (403)");
    const members = await callTool("list_company_members", {}, deputy.accessToken);
    expect(members.result?.isError).toBe(true);
  }, 90_000);
});
