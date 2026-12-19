import { beforeAll, describe, expect, it } from "vitest";
import { makeEnvelope, parseEnvelope, tenantKey, tenantObjectName } from "../src/tenant/helpers";
import { callTool, request, warmUp } from "./mcp";
import { type Connection, connect, newUser } from "./oauth";

const ctx = { orgId: "orgA", userId: "userA" };

describe("tenant helpers", () => {
  it("builds KV keys that start with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(ctx, "page", "42")).toBe("org:orgA:page:42");
  });

  it("gives two companies different keys for the same name", () => {
    expect(tenantKey({ orgId: "orgA" }, "settings")).not.toBe(tenantKey({ orgId: "orgB" }, "settings"));
  });

  it("refuses a key with no part, or a part that could fake another company's prefix", () => {
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx, "x:org:orgB:settings")).toThrow();
    expect(() => tenantKey(ctx, "a b")).toThrow();
    expect(() => tenantKey(ctx, "line\nbreak")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "org:evil" }, "settings")).toThrow();
  });

  it("names Durable Objects per user, or per company", () => {
    expect(tenantObjectName(ctx)).toBe("org:orgA:user:userA");
    expect(tenantObjectName(ctx, { scope: "company" })).toBe("org:orgA");
    expect(tenantObjectName({ orgId: "orgA", userId: "userB" })).not.toBe(tenantObjectName(ctx));
    expect(() => tenantObjectName({ orgId: "orgA", userId: "" })).toThrow();
  });

  it("makes an envelope with the company, the user and a request ID", () => {
    const envelope = makeEnvelope(ctx, "req-1");
    expect(envelope).toEqual({ orgId: "orgA", userId: "userA", requestId: "req-1" });
    expect(makeEnvelope(ctx).requestId.length).toBeGreaterThan(10);
  });

  it("accepts a good envelope and refuses a malformed or padded one", () => {
    expect(parseEnvelope({ orgId: "orgA", userId: "userA", requestId: "r" })).not.toBeNull();
    expect(parseEnvelope({ orgId: "orgA", userId: "userA" })).toBeNull();
    expect(parseEnvelope({ orgId: "orgA", userId: "userA", requestId: "r", role: "admin" })).toBeNull();
    expect(parseEnvelope("orgA")).toBeNull();
    expect(parseEnvelope(null)).toBeNull();
  });
});

describe("no tool takes a company or user from its input", () => {
  let companyA: Connection;
  let companyB: Connection;

  beforeAll(async () => {
    await warmUp();
    companyA = await connect(newUser("TenantA"));
    companyB = await connect(newUser("TenantB"));
  }, 120_000);

  it("lists no input property that names a company or a user", async () => {
    const reply = await request<{ tools: { name: string; inputSchema: { properties?: Record<string, unknown>; additionalProperties?: unknown } }[] }>(
      "tools/list",
      {},
      undefined,
      companyA.accessToken,
    );
    const tools = reply.result?.tools ?? [];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const names = Object.keys(tool.inputSchema.properties ?? {});
      for (const name of names) expect(name, `${tool.name}.${name}`).not.toMatch(/org|company|tenant|user/i);
      // Closed: an extra argument is refused rather than ignored.
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  const tools = ["describe_schema", "list_orders", "get_sales_summary", "list_company_members", "compare_designs", "answer_business_question"];
  it.each(tools)("refuses %s when an argument names another company", async (tool) => {
    const otherCompany = companyB.claims.org_id as string;
    for (const key of ["org_id", "orgId", "company", "user_id"]) {
      const reply = await callTool(tool, { [key]: otherCompany }, companyA.accessToken);
      // Either a protocol error or a tool error, never a successful answer.
      const refused = reply.error !== undefined || reply.result?.isError === true;
      expect(refused, `${tool} accepted ${key}`).toBe(true);
    }
  });
});
