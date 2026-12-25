/**
 * Search by words beside search by meaning (book lesson 19.14).
 *
 * Meaning is good at "something for frying" and bad at exact codes and sizes:
 * "950g" is not in any product's description vector, so the nearest meanings
 * are unrelated. Words do the opposite. The two ranked lists are merged with
 * reciprocal rank fusion: each list gives a product 1 / (60 + place), and the
 * scores add up, so a product both lists like comes first.
 *
 * This is kept only because the measured question set showed it helps
 * (evals/product-codes.json, run with npm run eval:product-codes): meaning alone put
 * the "950g" product fifth; with words beside it, it is first.
 */
const RRF_K = 60;

export type MatchedBy = "meaning" | "words" | "both";

export function fuse<T extends { name: string }>(
  byMeaning: T[],
  byWords: T[],
): (T & { matched_by: MatchedBy })[] {
  const scores = new Map<string, { item: T; score: number; meaning: boolean; words: boolean }>();
  const add = (list: T[], kind: "meaning" | "words") =>
    list.forEach((item, place) => {
      const entry = scores.get(item.name) ?? { item, score: 0, meaning: false, words: false };
      entry.score += 1 / (RRF_K + place + 1);
      entry[kind] = true;
      scores.set(item.name, entry);
    });
  add(byMeaning, "meaning");
  add(byWords, "words");
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ item, meaning, words }) => ({ ...item, matched_by: (meaning && words ? "both" : words ? "words" : "meaning") as MatchedBy }));
}
