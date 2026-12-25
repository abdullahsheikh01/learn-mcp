// Kept apart from the SQL so the evaluation script (plain Node) can import it.
import { BGE_M3_MODEL, TEST_MODEL } from "./embeddings.ts";

/**
 * The lowest similarity (1 minus cosine distance) a passage may have to count
 * as an answer. Below it the search abstains. The number depends on the model,
 * so it is chosen from the retrieval question set (book lesson 19.16), never by
 * feel: step 8's evals/retrieval.json is what tunes it.
 */
export function thresholdFor(model: string): number {
  if (model === TEST_MODEL) return 0.25;
  // Chosen from evals/retrieval.json: the weakest right passage scores 0.66 and the
  // strongest off-topic one 0.43, so 0.55 sits in the middle of the gap with room on both sides.
  if (model === BGE_M3_MODEL) return 0.55;
  throw new Error(`No threshold is set for the embeddings model ${model}.`);
}

export const SEARCH_LIMIT = 3;
