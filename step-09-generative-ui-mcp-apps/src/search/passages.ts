/**
 * Splits a policy document into one passage per rule (book lesson 19.13).
 *
 * A document is a title, a blank line, then numbered rules, one per line:
 *
 *   # Discounts
 *
 *   1. Sales reps may give up to 15% ...
 *
 * `line` is the line number in the file, counting the title and blank lines,
 * so "discounts.md, line 3" is where a person looks to check an answer.
 * One rule per passage means a match, the citation and the answer are all
 * about the same rule; a size-based split would mix several rules in one vector.
 */
export interface Passage {
  line: number;
  content: string;
}

/** The longest document add_policy_document accepts, so one call can't flood the embeddings model. */
export const MAX_DOCUMENT_CHARACTERS = 20_000;
export const MAX_PASSAGES = 60;

export function documentTitle(markdown: string, fallback: string): string {
  const heading = markdown.split("\n").find((l) => /^#\s+\S/.test(l));
  return heading ? heading.replace(/^#\s+/, "").trim() : fallback;
}

export function splitRules(markdown: string): Passage[] {
  const passages: Passage[] = [];
  markdown.split("\n").forEach((text, index) => {
    const rule = /^\s*\d+[.)]\s+(\S.*)$/.exec(text);
    if (rule) passages.push({ line: index + 1, content: rule[1]!.trim() });
  });
  return passages;
}
