import { describe, expect, it } from "vitest";
import { checkVectors, EMBEDDING_DIMENSIONS, embedderFor, testEmbedder, testVector, TEST_MODEL } from "../src/search/embeddings";
import { documentTitle, splitRules } from "../src/search/passages";

const cosine = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);

describe("the test embedder", () => {
  it("gives every text exactly 1,024 numbers, the same ones every time", async () => {
    const [first, second] = await testEmbedder.embed(["Unopened items can be returned within 14 days", "Unopened items can be returned within 14 days"]);
    expect(first).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(second).toEqual(first);
  });

  it("puts a question next to the rule it is about, and far from an unrelated one", () => {
    const question = testVector("Can I send back something I haven't opened and get a refund?");
    const rule = testVector("Unopened items can be returned within 14 days of delivery for a full refund.");
    const unrelated = testVector("A discount above 15% needs written approval from the sales manager.");
    expect(cosine(question, rule)).toBeGreaterThan(cosine(question, unrelated));
  });

  it("is selected by EMBEDDINGS=test, and names itself so stored vectors record their model", () => {
    expect(embedderFor({ EMBEDDINGS: "test", AI: { run: async () => ({}) } }).model).toBe(TEST_MODEL);
    expect(embedderFor({ EMBEDDINGS: "workers-ai", AI: { run: async () => ({}) } }).model).toBe("@cf/baai/bge-m3");
  });
});

describe("checkVectors", () => {
  it("fails loudly on a vector of the wrong length, as a 768-dimension model would give", () => {
    expect(() => checkVectors([new Array(768).fill(0.1)], 1)).toThrow(/needs exactly 1024/);
  });
  it("fails when the model returns a different number of vectors than texts", () => {
    expect(() => checkVectors([], 2)).toThrow(/0 vectors for 2 texts/);
  });
});

describe("splitting a document into passages", () => {
  const markdown = "# Discounts\n\n1. First rule.\n2. Second rule, longer.\n\nNot a rule.\n3) Third rule.\n";
  it("makes one passage per numbered rule, with its line in the file", () => {
    expect(splitRules(markdown)).toEqual([
      { line: 3, content: "First rule." },
      { line: 4, content: "Second rule, longer." },
      { line: 7, content: "Third rule." },
    ]);
  });
  it("reads the title from the heading", () => {
    expect(documentTitle(markdown, "x.md")).toBe("Discounts");
    expect(documentTitle("no heading", "x.md")).toBe("x.md");
  });
});
