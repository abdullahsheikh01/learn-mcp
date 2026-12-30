-- 0010: HNSW indexes for search by meaning (book lesson 19.13, field guide F4).
--
-- An HNSW index finds near neighbours without comparing the question with
-- every vector. It trades exactness for speed, so it only earns its place on
-- big tables: with a few thousand passages a plain scan is fast AND exact, and
-- Postgres rightly ignores the index (see the EXPLAIN walk-through in NOTES.md).
-- They are added now so the plan is ready when a company loads thousands of
-- documents, and so the question set measures retrieval with them in place.
--
-- vector_cosine_ops matches the <=> operator the searches use. The index is
-- used only for queries shaped ORDER BY embedding <=> $1 LIMIT n.
--
-- One index serves every company in the shared database: the company filter
-- (org_id, from row-level security) is applied AFTER the index is scanned.
-- For a small company inside a big table that can return fewer than n rows;
-- pgvector 0.8's iterative scans (SET hnsw.iterative_scan) fix that, and
-- list-partitioning by org_id is the next step if one tenant must never affect
-- another's recall. Neither is needed at this size.

CREATE INDEX policy_passages_embedding_idx ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_idx ON products USING hnsw (description_embedding vector_cosine_ops);
