/**
 * Loads a company's policy documents (and its product descriptions) into Neon,
 * split into one passage per rule and embedded with bge-m3:
 *
 *   npm run embed -- --set cedar  --org <shared company's organization id>
 *   npm run embed -- --set harbor --org <dedicated company's organization id> --url-var DATABASE_URL_DEDICATED_1
 *
 * Runs on your machine, never in the Worker. It connects as the database OWNER
 * (from .dev.vars.step-08) and, because row-level security is FORCED, names the
 * company in its transaction like everything else does. It calls Workers AI over
 * REST with a token read from a git-ignored file, .dev.vars.embed:
 *
 *   CLOUDFLARE_ACCOUNT_ID=...
 *   WORKERS_AI_API_TOKEN=...      <- not CLOUDFLARE_API_TOKEN: cf would pick that one up for deploys too
 *
 * EMBEDDINGS=test npm run embed -- ...   uses the stand-in embedder instead (no token, no network).
 * Those vectors carry the model name test-lexicon-v1, so real searches never read them.
 *
 * Run it again at any time: it replaces each document in one transaction, so a
 * second run changes nothing but the vectors.
 */
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget, loadDatabaseUrl } from "./db-env.ts";
import { type Embedder, restEmbedder, testEmbedder, toVectorLiteral } from "../src/search/embeddings.ts";
import { documentTitle, splitRules } from "../src/search/passages.ts";

const POLICIES_DIR = join(import.meta.dirname, "..", "data", "policies");

export function chooseEmbedder(embedEnvFile: string): Embedder {
  if (process.env.EMBEDDINGS === "test") return testEmbedder;
  if (existsSync(embedEnvFile)) process.loadEnvFile(embedEnvFile);
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!account || !token) {
    throw new Error(`Put CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN in ${embedEnvFile} (git-ignored), or run with EMBEDDINGS=test.`);
  }
  return restEmbedder(account, token);
}

export interface PolicyFile {
  /** The file name, such as discounts.md: the document's id and the name in a citation. */
  id: string;
  markdown: string;
}

/** Reads a policy set (a folder under data/policies) from disk. Only the command line uses this: the Worker tests have no disk. */
export async function readPolicySet(set: string): Promise<PolicyFile[]> {
  if (!/^[a-z0-9-]+$/.test(set)) throw new Error(`"${set}" is not a policy set name.`);
  const dir = join(POLICIES_DIR, set);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`No .md documents in ${dir}.`);
  return Promise.all(files.map(async (id) => ({ id, markdown: await readFile(join(dir, id), "utf8") })));
}

/** Loads one company's policy documents (and its product descriptions). Returns how many documents, passages and products it embedded. */
export async function loadPolicies(
  connectionString: string,
  orgId: string,
  files: PolicyFile[],
  embedder: Embedder,
): Promise<{ documents: number; passages: number; products: number }> {
  // Embed everything BEFORE opening a transaction: a slow or failing model
  // call must not hold a database transaction open.
  const documents = files.map((file) => ({ id: file.id, title: documentTitle(file.markdown, file.id), passages: splitRules(file.markdown) }));
  const texts = documents.flatMap((d) => d.passages.map((p) => p.content));
  const vectors = await embedder.embed(texts);

  const client = new pg.Client({ connectionString });
  client.on("error", (err) => console.error(`database connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    let next = 0;
    for (const doc of documents) {
      // Replace the whole document: its passages go with it (ON DELETE CASCADE).
      await client.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, doc.id]);
      await client.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'embed-script')", [orgId, doc.id, doc.title]);
      for (const passage of doc.passages) {
        await client.query(
          "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5::vector, $6)",
          [orgId, doc.id, passage.line, passage.content, toVectorLiteral(vectors[next++]!), embedder.model],
        );
      }
    }

    // Product descriptions: embed each distinct text once, for this company's products.
    const products = (await client.query<{ product_id: string; description: string }>(
      "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL",
      [orgId],
    )).rows;
    const productVectors = await embedder.embed(products.map((p) => p.description));
    for (const [i, product] of products.entries()) {
      await client.query(
        "UPDATE products SET description_embedding = $3::vector, description_embedding_model = $4 WHERE org_id = $1 AND product_id = $2",
        [orgId, product.product_id, toVectorLiteral(productVectors[i]!), embedder.model],
      );
    }

    await client.query("COMMIT");
    return { documents: documents.length, passages: texts.length, products: products.length };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      set: { type: "string" },
      org: { type: "string" },
      "env-file": { type: "string", default: ".dev.vars.step-08" },
      "url-var": { type: "string", default: "DATABASE_URL" },
      "embed-env-file": { type: "string", default: ".dev.vars.embed" },
    },
  });
  try {
    if (!values.set || !values.org) throw new Error("Usage: npm run embed -- --set cedar|harbor --org <organization id> [--url-var DATABASE_URL_DEDICATED_1]");
    const url = loadDatabaseUrl(values["env-file"], values["url-var"]);
    const embedder = chooseEmbedder(values["embed-env-file"]);
    console.log(`Loading policy set "${values.set}" for company ${values.org} on ${describeTarget(url, values["env-file"])} with ${embedder.model}`);
    console.log(await loadPolicies(url, values.org, await readPolicySet(values.set), embedder));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
