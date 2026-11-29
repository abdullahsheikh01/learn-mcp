import { z } from "zod";

/**
 * Input schemas shared by the notes tools, with error messages written for the
 * model. The SDK puts the field name in front ("title: can't be empty..."), so
 * each message says what is wrong and how to fix it.
 */

/** A note id. Ids only ever come from list_notes or create_note. */
export function noteIdSchema() {
  return z.uuid({
    error: (issue) =>
      issue.input === undefined
        ? "is required: pass the note's id from list_notes or create_note."
        : "must be a note id (a UUID like \"3f2b8c1e-9a4d-4c2e-8f1a-2b3c4d5e6f70\"). Get it from list_notes; don't make one up.",
  });
}

/** Required text: trimmed, not blank, and at most `max` characters. */
export function requiredTextSchema(max: number) {
  return z
    .string({ error: (issue) => (issue.input === undefined ? "is required." : "must be text.") })
    .trim()
    .min(1, { error: "can't be empty or only spaces." })
    .max(max, {
      error: (issue) =>
        `is too long: at most ${max} characters, and this one has ${String(issue.input).length}. Shorten it and try again.`,
    });
}
