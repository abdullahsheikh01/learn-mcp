/**
 * Turns text into vectors, in ONE place used by the Worker (questions, new
 * documents) and by the embed script (the loaded documents).
 *
 * The rule that matters most (book lesson 19.14): a question and the passages
 * it is compared with must be embedded by the SAME model. Vectors from two
 * models live in different spaces, so a distance between them means nothing,
 * even when both have the same length. Every stored vector therefore records
 * its model name, and search only reads vectors made by the model it asks with.
 */

/** Cloudflare's multilingual embeddings model on Workers AI. */
export const BGE_M3_MODEL = "@cf/baai/bge-m3";
/** The deterministic stand-in for tests and CI. It is NOT a real model: it checks wiring, not quality. */
export const TEST_MODEL = "test-lexicon-v1";
/** bge-m3 returns exactly this many numbers. The database column is vector(1024). */
export const EMBEDDING_DIMENSIONS = 1024;

/** The only part of the Workers AI binding this file uses, so Node scripts can import it without the Worker types. */
export interface AiBinding {
  run(model: string, input: { text: string[] }): Promise<unknown>;
}

export interface Embedder {
  /** Stored beside every vector, so search never mixes two models. */
  model: string;
  /** One vector per text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** Fails loudly unless there is one vector per text and every vector has 1,024 numbers. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  for (const [i, vector] of vectors.entries()) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || vector.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      throw new Error(
        `Vector ${i} has ${Array.isArray(vector) ? vector.length : "no"} numbers; the database column needs exactly ${EMBEDDING_DIMENSIONS}.`,
      );
    }
  }
  return vectors as number[][];
}

/** pgvector reads a vector from text like '[0.1,0.2,...]' (cast with ::vector). */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** bge-m3 inside the Worker, through the AI binding. No API key: the binding is the permission. */
export function workersAiEmbedder(ai: AiBinding): Embedder {
  return {
    model: BGE_M3_MODEL,
    async embed(texts) {
      if (texts.length === 0) return [];
      // 100 texts per call is the model's documented batch limit.
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 100) {
        const batch = texts.slice(i, i + 100);
        const result = (await ai.run(BGE_M3_MODEL, { text: batch })) as { data?: unknown };
        out.push(...checkVectors(result.data, batch.length));
      }
      return out;
    },
  };
}

/** bge-m3 from a local script, through Workers AI's REST API (needs an account ID and an API token). */
export function restEmbedder(accountId: string, apiToken: string): Embedder {
  return {
    model: BGE_M3_MODEL,
    async embed(texts) {
      if (texts.length === 0) return [];
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 100) {
        const batch = texts.slice(i, i + 100);
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3_MODEL}`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        if (!response.ok) throw new Error(`Workers AI answered ${response.status}. Check WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.`);
        const body = (await response.json()) as { result?: { data?: unknown } };
        out.push(...checkVectors(body.result?.data, batch.length));
      }
      return out;
    },
  };
}

// ---- The test embedder ----------------------------------------------------

// Words that mean the same thing in a sales policy question share one concept,
// so "refund" matches "money back" without a network call. A tiny fixed list,
// on purpose: it is enough to test the wiring, and the real model is measured
// separately (book lesson 19.16).
const CONCEPTS: Record<string, string[]> = {
  discount: ["discount", "rebate", "off", "reduction", "cheaper", "markdown"],
  approval: ["approval", "approve", "signed", "authority", "permission", "allowed", "authorise", "authorize", "sign"],
  refund: ["refund", "return", "back", "send", "exchange", "reimburse"],
  credit: ["credit", "terms", "pay", "payment", "invoice", "owe", "later", "overdue", "late", "paid", "interest"],
  new: ["new", "first", "beginner"],
  customer: ["customer", "client", "buyer", "account"],
  perishable: ["perishable", "fresh", "juice", "bread", "tea", "spice", "food", "expiry", "short-dated"],
  damaged: ["damaged", "faulty", "defective", "broken", "defect", "fault"],
  limit: ["limit", "maximum", "most", "cap", "above", "ceiling"],
};
const CONCEPT_OF = new Map<string, string>(Object.entries(CONCEPTS).flatMap(([concept, words]) => words.map((w) => [w, concept] as const)));
const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from get give has have how i if in is it me my of on or our so than that the their then there they this to up was we what when which who will with you your may must not never".split(
    " ",
  ),
);

/** A crude stem: enough that "returns", "returned" and "returning" meet. */
function stem(word: string): string {
  return word.replace(/(ing|ed|es|s)$/, "");
}

/** FNV-1a, so the same word always lands on the same dimension. */
function hash(word: string): number {
  let h = 0x811c9dc5;
  for (const ch of word) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** One text as a unit-length 1,024-number vector: words and their concepts, hashed into slots. */
export function testVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const raw of text.toLowerCase().match(/[a-z0-9%-]+/g) ?? []) {
    if (STOP_WORDS.has(raw)) continue;
    const word = CONCEPT_OF.has(raw) ? raw : stem(raw);
    const concept = CONCEPT_OF.get(word) ?? CONCEPT_OF.get(stem(raw)) ?? word;
    vector[hash(concept) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const length = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  // A text with no usable words has no direction: keep it as zeros. It matches nothing.
  return length === 0 ? vector : vector.map((n) => n / length);
}

export const testEmbedder: Embedder = {
  model: TEST_MODEL,
  async embed(texts) {
    return checkVectors(texts.map(testVector), texts.length);
  },
};

/**
 * The embedder for this Worker. EMBEDDINGS=test (set by the tests and CI)
 * selects the stand-in; anything else is the real model through the AI binding.
 */
export function embedderFor(env: { EMBEDDINGS?: string; AI: AiBinding }): Embedder {
  return env.EMBEDDINGS === "test" ? testEmbedder : workersAiEmbedder(env.AI);
}
