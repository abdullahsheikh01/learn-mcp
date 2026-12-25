import type { Client } from "pg";
import { toVectorLiteral } from "./embeddings";

export { SEARCH_LIMIT, thresholdFor } from "./threshold";
import { SEARCH_LIMIT } from "./threshold";

export interface FoundPassage {
  document: string;
  title: string;
  line: number;
  text: string;
  similarity: number;
}

export interface FoundProduct {
  name: string;
  category: string;
  list_price: number;
  description: string;
  similarity: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The nearest passages for ONE company. Call it inside forTenant: the policies
 * on policy_passages already limit every row to the company in
 * app.tenant_id, and `org_id = $1` says the same thing in the query, so a
 * mistake in one is caught by the other.
 *
 * `ORDER BY embedding <=> $2 LIMIT n` is the shape an index can serve. The
 * similarity is computed beside it, never ordered by.
 */
export async function nearestPassages(
  db: Client,
  args: { orgId: string; vector: number[]; model: string; limit?: number },
): Promise<FoundPassage[]> {
  const { rows } = await db.query<{ document: string; title: string; line: number; text: string; similarity: number }>(
    `SELECT p.document_id AS document, d.title, p.line, p.content AS text,
            1 - (p.embedding <=> $2::vector) AS similarity
     FROM policy_passages AS p
     JOIN policy_documents AS d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector
     LIMIT $4`,
    [args.orgId, toVectorLiteral(args.vector), args.model, args.limit ?? SEARCH_LIMIT],
  );
  return rows.map((r) => ({ ...r, similarity: round(Number(r.similarity)) }));
}

/** The models this company's passages were embedded with, to tell "nothing close" from "wrong model". */
export async function modelsInUse(db: Client, orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ embedding_model: string }>("SELECT DISTINCT embedding_model FROM policy_passages WHERE org_id = $1", [orgId]);
  return rows.map((r) => r.embedding_model);
}

export async function nearestProducts(
  db: Client,
  args: { orgId: string; vector: number[]; model: string; limit: number },
): Promise<FoundProduct[]> {
  const { rows } = await db.query<{ name: string; category: string; list_price: string; description: string; similarity: number }>(
    `SELECT p.name, c.name AS category, p.list_price, p.description,
            1 - (p.description_embedding <=> $2::vector) AS similarity
     FROM products AS p
     JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_embedding_model = $3
     ORDER BY p.description_embedding <=> $2::vector
     LIMIT $4`,
    [args.orgId, toVectorLiteral(args.vector), args.model, args.limit],
  );
  return rows.map((r) => ({ ...r, list_price: Number(r.list_price), similarity: round(Number(r.similarity)) }));
}

/**
 * Products whose NAME contains every word of the text (codes and sizes such as
 * "950g" included), by Postgres full-text search. Call it inside forTenant.
 * Similarity is 1: a word match is exact, so it is never held back by the
 * meaning threshold.
 */
export async function productsByWords(db: Client, args: { orgId: string; text: string; limit: number }): Promise<FoundProduct[]> {
  const { rows } = await db.query<{ name: string; category: string; list_price: string; description: string | null }>(
    `SELECT p.name, c.name AS category, p.list_price, p.description
     FROM products AS p
     JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND to_tsvector('simple', p.name) @@ plainto_tsquery('simple', $2)
     ORDER BY ts_rank(to_tsvector('simple', p.name), plainto_tsquery('simple', $2)) DESC, p.name
     LIMIT $3`,
    [args.orgId, args.text, args.limit],
  );
  return rows.map((r) => ({ name: r.name, category: r.category, list_price: Number(r.list_price), description: r.description ?? "", similarity: 1 }));
}
