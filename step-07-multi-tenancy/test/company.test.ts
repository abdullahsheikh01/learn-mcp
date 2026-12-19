import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../src/tenant/helpers";
import { callTool, warmUp } from "./mcp";
import { type Connection, call, connect, newUser, ORIGIN, type TestUser } from "./oauth";

interface Settings {
  currency: string;
  fiscal_year_start_month: number;
  sales_threshold: number;
}

/** Signs a person in on the login page, as a browser would, and returns their session cookie. */
async function browserSession(user: TestUser): Promise<string> {
  const response = await call("/login", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ mode: "sign-in", email: user.email, password: user.password }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  expect(cookie).toContain("session_token");
  return cookie;
}

const idOf = (acceptUrl: string) => new URL(acceptUrl).searchParams.get("id")!;

/** The accept page, as a signed-in browser: GET it, then press Join. */
async function acceptInvitation(cookie: string, id: string): Promise<{ page: string; joined: string }> {
  const page = await (await call(`/accept-invitation?id=${id}`, { headers: { cookie } })).text();
  const posted = await call("/accept-invitation", {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id }),
  });
  return { page, joined: await posted.text() };
}

let admin: Connection;
let adminOrg: string;
let rival: Connection; // another company's admin
let rivalUser: TestUser;
let rivalOrg: string;
let joinerUser: TestUser;
let joiner: Connection; // joins the admin's company by invitation
let acceptUrl = "";

const get = (token: string) => callTool<Settings>("get_company_settings", {}, token);
const update = (token: string, args: Record<string, unknown>) => callTool<Settings>("update_company_settings", args, token);

beforeAll(async () => {
  await warmUp();
  admin = await connect(newUser("CompanyAdmin"));
  rivalUser = newUser("RivalAdmin");
  rival = await connect(rivalUser);
  adminOrg = admin.claims.org_id as string;
  rivalOrg = rival.claims.org_id as string;
  joinerUser = newUser("Joiner");
  await connect(joinerUser); // signs up (and gets a personal company of their own)
}, 120_000);

describe("invite_member and the accept page", () => {
  it("lets an admin invite, and returns a link because the server sends no email", async () => {
    const reply = await callTool<{ accept_url: string; email: string }>("invite_member", { email: joinerUser.email, role: "member" }, admin.accessToken);
    expect(reply.result?.isError, reply.result?.content[0]?.text).toBeFalsy();
    acceptUrl = reply.result!.structuredContent!.accept_url;
    expect(acceptUrl).toMatch(/\/accept-invitation\?id=[A-Za-z0-9_-]{16,}$/);
    expect(reply.result!.content[0]!.text).toContain("No email was sent");
  });

  it("renews the same invitation when the admin invites the same address again", async () => {
    const again = await callTool<{ accept_url: string }>("invite_member", { email: joinerUser.email.toUpperCase(), role: "member" }, admin.accessToken);
    expect(idOf(again.result!.structuredContent!.accept_url)).toBe(idOf(acceptUrl));
  });

  it("refuses to accept without signing in, with a different email, or with a made-up link", async () => {
    const anonymous = await call(`/accept-invitation?id=${idOf(acceptUrl)}`);
    expect(await anonymous.text()).toContain("Sign in or create an account");

    const rivalCookie = await browserSession(rivalUser);
    const wrong = await acceptInvitation(rivalCookie, idOf(acceptUrl));
    expect(wrong.joined).toContain("different email address");

    const fake = await call(`/accept-invitation?id=${"x".repeat(24)}`);
    expect(await fake.text()).toContain("not valid");
  });

  it("lets the invited person join, as the invited role, and only once the right account accepts", async () => {
    const cookie = await browserSession(joinerUser);
    const result = await acceptInvitation(cookie, idOf(acceptUrl));
    expect(result.page).toContain("You will join as member");
    expect(result.joined).toContain("You joined");
    joiner = await connect(joinerUser, { signUp: false, chooseCompany: adminOrg });
    expect(joiner.claims.org_id).toBe(adminOrg);

    // The link is used up.
    const second = await acceptInvitation(cookie, idOf(acceptUrl));
    expect(second.joined).toContain("not valid");
  }, 60_000);

  it("refuses a member who tries to invite, and an admin inviting someone already in the company", async () => {
    const member = await callTool("invite_member", { email: "someone@example.com", role: "member" }, joiner.accessToken);
    expect(member.result?.isError).toBe(true);
    expect(member.result?.content[0]?.text).toContain("Forbidden (403)");

    const already = await callTool("invite_member", { email: joinerUser.email }, admin.accessToken);
    expect(already.result?.isError).toBe(true);
    expect(already.result?.content[0]?.text).toContain("already a member");
  });
});

describe("list_my_companies", () => {
  it("lists the member's two companies, marks the current one and says that no tool switches", async () => {
    const reply = await callTool<{ companies: { name: string; role: string; current: boolean }[] }>("list_my_companies", {}, joiner.accessToken);
    const companies = reply.result!.structuredContent!.companies;
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toHaveLength(1);
    expect(companies.find((c) => c.current)?.role).toBe("member");
    expect(reply.result!.content[0]!.text).toContain("reconnect");
    expect(JSON.stringify(reply.result)).not.toContain(adminOrg);
  });
});

describe("company settings", () => {
  it("returns the defaults for a company that never saved any, and caches them under the company's key", async () => {
    const reply = await get(admin.accessToken);
    expect(reply.result?.structuredContent).toEqual({ currency: "USD", fiscal_year_start_month: 1, sales_threshold: 0 });
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: adminOrg }, "settings"))).not.toBeNull();
  });

  it("lets a member read the settings but refuses a member's change with a 403-style error", async () => {
    expect((await get(joiner.accessToken)).result?.isError).toBeFalsy();
    const refused = await update(joiner.accessToken, { currency: "PKR" });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content[0]?.text).toContain("Forbidden (403)");
    expect((await get(admin.accessToken)).result?.structuredContent?.currency).toBe("USD");
  });

  it("saves an admin's change, clears the cache and serves the new value", async () => {
    const saved = await update(admin.accessToken, { currency: "PKR", sales_threshold: 50000 });
    expect(saved.result?.isError, saved.result?.content[0]?.text).toBeFalsy();
    expect(saved.result?.structuredContent).toEqual({ currency: "PKR", fiscal_year_start_month: 1, sales_threshold: 50000 });
    // The stale entry is gone straight after the write.
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: adminOrg }, "settings"))).toBeNull();
    expect((await get(joiner.accessToken)).result?.structuredContent?.currency).toBe("PKR");
    // Fields that were not sent stay as they were.
    const second = await update(admin.accessToken, { fiscal_year_start_month: 7 });
    expect(second.result?.structuredContent).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 });
  });

  it("keeps one company's settings and cache entry apart from another's", async () => {
    expect((await get(rival.accessToken)).result?.structuredContent).toEqual({ currency: "USD", fiscal_year_start_month: 1, sales_threshold: 0 });
    await get(admin.accessToken); // fills the admin company's own entry again
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: rivalOrg }, "settings"))).toContain('"USD"');
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: adminOrg }, "settings"))).toContain('"PKR"');
    const keys = (await env.SETTINGS_KV.list()).keys.map((k) => k.name);
    for (const key of keys) expect(key).toMatch(/^org:[A-Za-z0-9_-]+:/);
  });

  it("refuses bad values and an empty change, without changing anything", async () => {
    for (const bad of [{ currency: "XXX" }, { fiscal_year_start_month: 13 }, { sales_threshold: -1 }, { org_id: rivalOrg, currency: "EUR" }]) {
      const reply = await update(admin.accessToken, bad);
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(bad)).toBe(true);
    }
    const empty = await update(admin.accessToken, {});
    expect(empty.result?.isError).toBe(true);
    expect((await get(admin.accessToken)).result?.structuredContent).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 });
    expect((await get(rival.accessToken)).result?.structuredContent?.currency).toBe("USD");
  });
});

describe("remove_member", () => {
  it("refuses a member, the admin removing themselves, and a person who is not in the company", async () => {
    const member = await callTool("remove_member", { email: "anyone@example.com" }, joiner.accessToken);
    expect(member.result?.content[0]?.text).toContain("Forbidden (403)");

    const self = await callTool("remove_member", { email: (await adminEmail()) }, admin.accessToken);
    expect(self.result?.isError).toBe(true);

    const outsider = await callTool("remove_member", { email: rivalUser.email }, admin.accessToken);
    expect(outsider.result?.content[0]?.text).toContain("not a member");
    const unknown = await callTool("remove_member", { email: "nobody-at-all@example.com" }, admin.accessToken);
    expect(unknown.result?.content[0]?.text).toBe(outsider.result?.content[0]?.text?.replace(rivalUser.email, "nobody-at-all@example.com"));
  });

  it("removes a member, who is refused on their very next call with the same token", async () => {
    expect((await get(joiner.accessToken)).result?.isError).toBeFalsy();
    const removed = await callTool("remove_member", { email: joinerUser.email }, admin.accessToken);
    expect(removed.result?.isError, removed.result?.content[0]?.text).toBeFalsy();
    const response = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${joiner.accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
  });
});

/** The admin's email: the one in the first member row of the admin's company. */
async function adminEmail(): Promise<string> {
  const reply = await callTool<{ members: { email: string; role: string }[] }>("list_company_members", {}, admin.accessToken);
  return reply.result!.structuredContent!.members.find((m) => m.role === "admin")!.email;
}
