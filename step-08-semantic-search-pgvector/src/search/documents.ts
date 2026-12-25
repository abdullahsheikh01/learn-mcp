import type { Client } from "pg";
import { toVectorLiteral } from "./embeddings";
import type { Passage } from "./passages";

/**
 * Replaces ONE policy document of ONE company with a new version. Call it
 * inside forTenant, so the delete and the inserts are a single transaction:
 * a failure anywhere leaves the previous version exactly as it was, and a
 * search never sees half a document.
 *
 * The old passages go with the old document row (ON DELETE CASCADE). Both
 * tables' row-level security policies check org_id, so this can only ever touch
 * the signed-in company's rows.
 */
export async function replaceDocument(
  db: Client,
  args: { orgId: string; userId: string; documentId: string; title: string; passages: Passage[]; vectors: number[][]; model: string },
): Promise<{ replaced: boolean }> {
  const { rowCount } = await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [args.orgId, args.documentId]);
  await db.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)", [
    args.orgId,
    args.documentId,
    args.title,
    args.userId,
  ]);
  // One statement for every passage: the arrays line up by position.
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, t.line, t.content, t.embedding::vector, $6
     FROM unnest($3::int[], $4::text[], $5::text[]) AS t (line, content, embedding)`,
    [args.orgId, args.documentId, args.passages.map((p) => p.line), args.passages.map((p) => p.content), args.vectors.map(toVectorLiteral), args.model],
  );
  return { replaced: (rowCount ?? 0) > 0 };
}
