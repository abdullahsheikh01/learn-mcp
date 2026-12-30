/**
 * Compares search by meaning, search by words and the two merged, on the
 * product-code questions in evals/product-codes.json (book lessons 19.14 and 19.16):
 *
 *   npm run eval:product-codes -- --org demo        # the real model; needs .dev.vars.embed and .dev.vars.step-09
 *
 * It reads the company's product names and descriptions as the database OWNER
 * (naming the company, because row-level security is forced), embeds the
 * descriptions in memory, and reports where the expected product ranks in each
 * list. Run it before deciding whether hybrid search earns its place.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { loadDatabaseUrl } from "./db-env.ts";
import { chooseEmbedder } from "./embed.ts";
import { fuse } from "../src/search/hybrid.ts";

const { values } = parseArgs({
  options: { org: { type: "string", default: "demo" }, "env-file": { type: "string", default: ".dev.vars.step-09" }, "embed-env-file": { type: "string", default: ".dev.vars.embed" } },
});
const questions = (JSON.parse(await readFile(join(import.meta.dirname, "..", "evals", "product-codes.json"), "utf8")) as { questions: { question: string; expect: string }[] }).questions;
const client = new pg.Client({ connectionString: loadDatabaseUrl(values["env-file"]) });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [values.org]);
  const products = (await client.query<{ name: string; description: string }>("SELECT name, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [values.org])).rows;
  const embedder = chooseEmbedder(values["embed-env-file"]);
  const productVectors = await embedder.embed(products.map((p) => p.description));
  const questionVectors = await embedder.embed(questions.map((q) => q.question));
  const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
  const totals = { meaning: 0, words: 0, hybrid: 0 };
  for (const [i, q] of questions.entries()) {
    const byMeaning = products.map((p, j) => ({ name: p.name, s: dot(questionVectors[i]!, productVectors[j]!) })).sort((a, b) => b.s - a.s);
    const byWords = (await client.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 AND to_tsvector('simple', name) @@ plainto_tsquery('simple', $2)", [values.org, q.question])).rows;
    const place = (names: string[]) => names.indexOf(q.expect) + 1;
    const rank = {
      meaning: place(byMeaning.map((m) => m.name)),
      words: place(byWords.map((w) => w.name)),
      hybrid: place(fuse(byMeaning.slice(0, 5), byWords).map((h) => h.name)),
    };
    for (const k of ["meaning", "words", "hybrid"] as const) if (rank[k] >= 1 && rank[k] <= 3) totals[k]++;
    console.log(`${JSON.stringify(q.question)} -> ${q.expect}: meaning place ${rank.meaning || "none"}, words place ${rank.words || "none"}, hybrid place ${rank.hybrid || "none"}`);
  }
  console.log(`In the top three: meaning ${totals.meaning}/${questions.length}, words ${totals.words}/${questions.length}, hybrid ${totals.hybrid}/${questions.length}`);
  await client.query("ROLLBACK");
} finally {
  await client.end();
}
