/**
 * Measures retrieval with the fixed question set in evals/retrieval.json
 * (book lesson 19.16), and fails the build when it gets worse:
 *
 *   npm run eval:retrieval                  # the real model (needs .dev.vars.embed, see npm run embed)
 *   EMBEDDINGS=test npm run eval:retrieval  # the stand-in embedder: no token, no network (what CI runs)
 *   npm run eval:retrieval -- --sweep       # also show the result at other thresholds, to choose one
 *
 * Two numbers, per the book:
 *   found      answerable questions whose expected document AND line are in the top three
 *              passages that clear the threshold
 *   abstained  off-topic questions for which NOTHING clears the threshold
 * Exit code 1 if either is below the minimum recorded for this model in the file.
 *
 * It embeds the policy files in memory and ranks by cosine similarity, which is
 * the same arithmetic the database does with `<=>`; so it needs no database and
 * can run anywhere. (The tools' SQL and tenant isolation are tested in
 * test/search.test.ts.) It reads the same files `npm run embed` loads, split by
 * the same function, so the passages measured are the passages stored.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chooseEmbedder, readPolicySet } from "./embed.ts";
import type { Embedder } from "../src/search/embeddings.ts";
import { SEARCH_LIMIT, thresholdFor } from "../src/search/threshold.ts";
import { splitRules } from "../src/search/passages.ts";

interface Question {
  id: string;
  company: string;
  question: string;
  expect: "abstain" | { document: string; line: number };
}
interface QuestionSet {
  questions: Question[];
  minimum: Record<string, { found: number; abstained: number }>;
}
interface Ranked {
  document: string;
  line: number;
  similarity: number;
}

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);

/** Every question's ranked passages for its own company, best first (before any threshold). */
export async function rankAll(set: QuestionSet, embedder: Embedder): Promise<Map<string, Ranked[]>> {
  const ranked = new Map<string, Ranked[]>();
  for (const company of new Set(set.questions.map((q) => q.company))) {
    const files = await readPolicySet(company);
    const passages = files.flatMap((f) => splitRules(f.markdown).map((p) => ({ document: f.id, ...p })));
    const vectors = await embedder.embed(passages.map((p) => p.content));
    const mine = set.questions.filter((q) => q.company === company);
    const questionVectors = await embedder.embed(mine.map((q) => q.question));
    mine.forEach((q, i) => {
      // Cosine similarity, like the SQL's 1 - (embedding <=> question). Vectors are unit length (or zero).
      ranked.set(
        q.id,
        passages
          .map((p, j) => ({ document: p.document, line: p.line, similarity: dot(questionVectors[i]!, vectors[j]!) }))
          .sort((a, b) => b.similarity - a.similarity),
      );
    });
  }
  return ranked;
}

/** The two numbers at one threshold. */
export function score(set: QuestionSet, ranked: Map<string, Ranked[]>, threshold: number) {
  let found = 0;
  let answerable = 0;
  let abstained = 0;
  let offTopic = 0;
  const rows = set.questions.map((q) => {
    const kept = ranked.get(q.id)!.filter((r) => r.similarity >= threshold).slice(0, SEARCH_LIMIT);
    if (q.expect === "abstain") {
      offTopic++;
      const ok = kept.length === 0;
      if (ok) abstained++;
      return { id: q.id, ok, detail: ok ? "abstained" : `returned ${kept[0]!.document} line ${kept[0]!.line} (${kept[0]!.similarity.toFixed(2)})` };
    }
    answerable++;
    const expected = q.expect;
    const hit = kept.findIndex((r) => r.document === expected.document && r.line === expected.line);
    if (hit >= 0) found++;
    const best = ranked.get(q.id)![0]!;
    return {
      id: q.id,
      ok: hit >= 0,
      detail: hit >= 0 ? `found at place ${hit + 1}` : kept.length === 0 ? `abstained (best was ${best.document} line ${best.line}, ${best.similarity.toFixed(2)})` : `missed; top was ${kept[0]!.document} line ${kept[0]!.line}`,
    };
  });
  return { found, answerable, abstained, offTopic, rows };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "embed-env-file": { type: "string", default: ".dev.vars.embed" },
      threshold: { type: "string" },
      sweep: { type: "boolean", default: false },
    },
  });
  try {
    const set = JSON.parse(await readFile(join(import.meta.dirname, "..", "evals", "retrieval.json"), "utf8")) as QuestionSet;
    const embedder = chooseEmbedder(values["embed-env-file"]);
    const threshold = values.threshold ? Number(values.threshold) : thresholdFor(embedder.model);
    const ranked = await rankAll(set, embedder);
    const result = score(set, ranked, threshold);

    console.log(`Model ${embedder.model}, threshold ${threshold}`);
    for (const row of result.rows) console.log(`  ${row.ok ? "ok  " : "FAIL"} ${row.id}: ${row.detail}`);
    console.log(`found in the top three: ${result.found}/${result.answerable}`);
    console.log(`abstained when it should: ${result.abstained}/${result.offTopic}`);

    if (values.sweep) {
      console.log("\nThreshold sweep (found, abstained):");
      for (let t = 0.1; t <= 0.8001; t += 0.05) {
        const r = score(set, ranked, t);
        console.log(`  ${t.toFixed(2)}  found ${r.found}/${r.answerable}  abstained ${r.abstained}/${r.offTopic}`);
      }
    }

    const minimum = set.minimum[embedder.model];
    if (!minimum) throw new Error(`No minimum is recorded for ${embedder.model} in evals/retrieval.json. Run it once, then add its numbers.`);
    const failures: string[] = [];
    if (result.found < minimum.found) failures.push(`found ${result.found} is below the minimum ${minimum.found}`);
    if (result.abstained < minimum.abstained) failures.push(`abstained ${result.abstained} is below the minimum ${minimum.abstained}`);
    if (failures.length > 0) {
      console.error(`\nRetrieval got worse: ${failures.join("; ")}.`);
      process.exit(1);
    }
    console.log(`\nAt or above the minimum (found ${minimum.found}, abstained ${minimum.abstained}).`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
