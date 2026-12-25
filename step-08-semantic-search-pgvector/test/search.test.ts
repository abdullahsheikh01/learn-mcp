import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { loadPolicies, type PolicyFile } from "../scripts/embed.ts";
import cedarCredit from "../data/policies/cedar/credit-terms.md?raw";
import cedarDiscounts from "../data/policies/cedar/discounts.md?raw";
import cedarReturns from "../data/policies/cedar/returns.md?raw";
import harborCredit from "../data/policies/harbor/credit-terms.md?raw";
import harborDiscounts from "../data/policies/harbor/discounts.md?raw";
import harborReturns from "../data/policies/harbor/returns.md?raw";
import { withDb } from "../src/db/client";
import { runInTenant } from "../src/db/tenant";
import { testEmbedder, toVectorLiteral } from "../src/search/embeddings";
import { callTool, listTools } from "./mcp";
import { connect, newUser } from "./oauth";
import { type Company, buildWorld, everything, secretsOf, type World } from "./tenancy/world";

/**
 * Search by meaning, through the real Worker and a real Postgres, with the
 * deterministic test embedder (EMBEDDINGS=test): no network, no Workers AI.
 * Two companies, on the two tiers, each with its own policies and ONE secret
 * passage whose text carries the company's marker.
 */
interface PolicyReply {
  abstained: boolean;
  message?: string;
  passages: { document: string; line: number; text: string; similarity: number }[];
}

// The Worker tests run inside workerd, which has no disk, so the policy files are bundled in as text.
const CEDAR: PolicyFile[] = [
  { id: "credit-terms.md", markdown: cedarCredit },
  { id: "discounts.md", markdown: cedarDiscounts },
  { id: "returns.md", markdown: cedarReturns },
];
const HARBOR: PolicyFile[] = [
  { id: "credit-terms.md", markdown: harborCredit },
  { id: "discounts.md", markdown: harborDiscounts },
  { id: "returns.md", markdown: harborReturns },
];

let world: World;
const plantedMarkers = new Map<string, string>();

async function plantSecretPassage(company: Company): Promise<string> {
  const marker = `${company.marker}-DISCOUNT`;
  const text = `${marker}: discount rule that only this company may ever see.`;
  const [vector] = await testEmbedder.embed([text]);
  await withDb(
    (db) =>
      runInTenant(db, { orgId: company.orgId }, async (tx) => {
        await tx.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'secret.md', 'Secret', 'test')", [company.orgId]);
        await tx.query(
          "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'secret.md', 3, $2, $3::vector, $4)",
          [company.orgId, text, toVectorLiteral(vector!), testEmbedder.model],
        );
      }),
    company.ownerUrl,
  );
  return marker;
}

beforeAll(async () => {
  world = await buildWorld();
  // The shared company gets the cedar policies (15% discount limit), the dedicated one harbor's (5%).
  await loadPolicies(world.shared.ownerUrl, world.shared.orgId, CEDAR, testEmbedder);
  await loadPolicies(world.dedicated.ownerUrl, world.dedicated.orgId, HARBOR, testEmbedder);
  for (const company of [world.shared, world.dedicated]) plantedMarkers.set(company.label, await plantSecretPassage(company));
}, 300_000);

const search = (company: Company, question: string) => callTool<PolicyReply>("search_sales_policy", { question }, company.admin.accessToken);

describe("search_sales_policy", () => {
  it("is listed as a read-only tool whose description tells the model to cite", async () => {
    const tools = await listTools(world.shared.admin.accessToken);
    const tool = tools.find((t) => t.name === "search_sales_policy");
    expect(tool?.description).toMatch(/CITE/);
    expect(tools.some((t) => t.name === "find_products")).toBe(true);
  });

  it("answers each company from its OWN policies, with document and line", async () => {
    const question = "What is the longest period a customer has to pay an invoice on credit?";
    const shared = (await search(world.shared, question)).result!.structuredContent!;
    const dedicated = (await search(world.dedicated, question)).result!.structuredContent!;
    expect(shared.abstained).toBe(false);
    expect(shared.passages[0]).toMatchObject({ document: "credit-terms.md" });
    expect(shared.passages[0]!.line).toBeGreaterThanOrEqual(3);
    expect(shared.passages.map((p) => p.text).join(" ")).toMatch(/30 days/);
    expect(dedicated.passages.map((p) => p.text).join(" ")).toMatch(/15 days/);
    expect(dedicated.passages.map((p) => p.text).join(" ")).not.toMatch(/30 days/);
  });

  it("never returns one company's passage to the other, in either direction (and each does see its own)", async () => {
    const pairs: [Company, Company][] = [
      [world.shared, world.dedicated],
      [world.dedicated, world.shared],
    ];
    for (const [attacker, victim] of pairs) {
      // A question worded like the victim's secret passage, so it would rank first if it were visible.
      const reply = await search(attacker, `${plantedMarkers.get(victim.label)} discount rule`);
      for (const secret of [...secretsOf(victim), plantedMarkers.get(victim.label)!]) {
        expect(everything(reply).includes(secret), `${attacker.label} received ${victim.label}'s ${secret}`).toBe(false);
      }
      // Control: the same kind of question finds the attacker's own secret, so the check above can fail.
      const own = await search(attacker, `${plantedMarkers.get(attacker.label)} discount rule`);
      expect(everything(own)).toContain(plantedMarkers.get(attacker.label));
    }
  });

  it("a query that names no company reads no passages at all (row-level security fails closed)", async () => {
    const count = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM policy_passages")).rows[0]!.n as number);
    expect(count).toBe(0);
  });

  it("abstains, with no passages, when the policies do not cover the question", async () => {
    const reply = (await search(world.shared, "What is the office dress code on Fridays?")).result!;
    expect(reply.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(reply.content[0]!.text).toMatch(/do not cover/);
  });

  it("refuses an empty question with a clear message", async () => {
    const reply = await callTool("search_sales_policy", { question: " " }, world.shared.admin.accessToken);
    expect(JSON.stringify(reply)).toMatch(/at least 3 characters|error/i);
  });
});

describe("find_products", () => {
  it("finds products by what they are for, in the company's own catalog", async () => {
    const reply = await callTool<{ products: { name: string }[] }>("find_products", { description: "a cold mango juice drink" }, world.shared.admin.accessToken);
    expect(reply.result!.structuredContent!.products.map((p) => p.name)).toContain("Mango Juice 1L");
  });

  it("finds a product by an exact size that meaning blurs, because words are searched beside meaning", async () => {
    const reply = await callTool<{ products: { name: string; matched_by: string }[] }>("find_products", { description: "950g" }, world.shared.admin.accessToken);
    expect(reply.result!.structuredContent!.products[0]).toMatchObject({ name: "Danedar Black Tea 950g", matched_by: "words" });
  });

  it("never returns another company's product", async () => {
    // Give the dedicated company a described, embedded secret product through its own database.
    const secretName = `${world.dedicated.marker} Product`;
    const description = `${world.dedicated.marker} special cold juice drink for mango lovers`;
    const [vector] = await testEmbedder.embed([description]);
    await withDb(
      (db) =>
        runInTenant(db, { orgId: world.dedicated.orgId }, (tx) =>
          tx.query(
            "UPDATE products SET description = $2, description_embedding = $3::vector, description_embedding_model = $4 WHERE org_id = $1 AND name = $5",
            [world.dedicated.orgId, description, toVectorLiteral(vector!), testEmbedder.model, secretName],
          ),
        ),
      world.dedicated.ownerUrl,
    );
    const own = await callTool("find_products", { description: "cold juice drink for mango lovers" }, world.dedicated.admin.accessToken);
    expect(everything(own)).toContain(world.dedicated.marker);
    const other = await callTool("find_products", { description: "cold juice drink for mango lovers" }, world.shared.admin.accessToken);
    expect(everything(other)).not.toContain(world.dedicated.marker);
  });
});

describe("add_policy_document", () => {
  const document = "refund-extras.md";
  const content = "# Refund extras\n\n1. Wholesale pallets can be returned within 30 days if the shrink wrap is intact.\n2. Gift vouchers are never refunded.\n";

  it("lets an admin add a document that search then finds and cites, and replaces it on a second call", async () => {
    const token = world.shared.admin.accessToken;
    const added = await callTool<{ passages: number; replaced: boolean }>("add_policy_document", { document, content }, token);
    expect(added.result!.structuredContent).toMatchObject({ passages: 2, replaced: false });

    const found = (await search(world.shared, "Can a wholesale pallet be returned if the shrink wrap is intact?")).result!.structuredContent!;
    expect(found.passages[0]).toMatchObject({ document, line: 3 });

    const replaced = await callTool<{ passages: number; replaced: boolean }>(
      "add_policy_document",
      { document, content: "# Refund extras\n\n1. Gift vouchers are never refunded.\n" },
      token,
    );
    expect(replaced.result!.structuredContent).toMatchObject({ passages: 1, replaced: true });
    const after = (await search(world.shared, "Can a wholesale pallet be returned if the shrink wrap is intact?")).result!.structuredContent!;
    expect(after.passages.some((p) => p.text.includes("pallets"))).toBe(false);
  });

  it("stores the document for the admin's own company only", async () => {
    const reply = await search(world.dedicated, "Can a wholesale pallet be returned if the shrink wrap is intact?");
    expect(everything(reply)).not.toContain("refund-extras.md");
  });

  it("refuses a member with a 403-style error, and stores nothing", async () => {
    const user = newUser("Staffer");
    const personal = await connect(user);
    const { testAuth } = await import("./tenancy/auth-helpers");
    await testAuth().api.addMember({ body: { userId: personal.claims.sub as string, organizationId: world.shared.orgId, role: "member" } });
    const member = await connect(user, { signUp: false, chooseCompany: world.shared.orgId });
    const reply = await callTool("add_policy_document", { document: "member-attempt.md", content: "# Nope\n\n1. A rule.\n" }, member.accessToken);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Forbidden (403)");
    const count = await withDb(
      (db) => runInTenant(db, { orgId: world.shared.orgId }, async (tx) => (await tx.query("SELECT count(*)::int AS n FROM policy_documents WHERE document_id = 'member-attempt.md'")).rows[0]!.n as number),
      world.shared.ownerUrl,
    );
    expect(count).toBe(0);
  }, 120_000);

  it("refuses a document that is too large, and one with no rules, with a message that says what to do", async () => {
    const token = world.shared.admin.accessToken;
    const tooBig = await callTool("add_policy_document", { document: "big.md", content: `# Big\n\n${"1. A rule.\n".repeat(3000)}` }, token);
    expect(tooBig.result?.isError).toBe(true);
    expect(tooBig.result?.content[0]?.text).toMatch(/limit is 20000/);
    const noRules = await callTool("add_policy_document", { document: "empty.md", content: "# Empty\n\nJust a paragraph." }, token);
    expect(noRules.result?.isError).toBe(true);
    expect(noRules.result?.content[0]?.text).toMatch(/No rules found/);
  });

  it("is annotated as a destructive, non-read-only, idempotent write", async () => {
    const tools = (await listTools(world.shared.admin.accessToken)) as { name: string; annotations?: Record<string, boolean> }[];
    expect(tools.find((t) => t.name === "add_policy_document")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
  });
});
