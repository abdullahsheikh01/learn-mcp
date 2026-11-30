import { InvalidCursorError, UnreadableNoteError } from "../notes/store";

/**
 * Tool errors the model can act on.
 *
 * A thrown error reaches the model as a vague failure, or not at all. A result
 * with `isError: true` and a message that names the next step ("call
 * list_notes to find the id") lets the model fix the call itself.
 */
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Runs a tool's work and turns anything it throws into a clear tool error, so
 * no tool call ever fails with an opaque exception.
 */
export async function withErrorHandling<T>(tool: string, run: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InvalidCursorError) {
      return toolError(
        "That cursor is not valid or has expired. Call list_notes again without a cursor to start from the first page.",
      );
    }
    if (error instanceof UnreadableNoteError) {
      return toolError(
        `Note ${error.id} is stored in a format this server can't read, so it can't be shown. ` +
          "Tell the user; they can remove it with delete_note.",
      );
    }
    // Anything else is unexpected (for example KV being unreachable). Log the
    // details for us, and give the model a safe message without internals.
    console.error(JSON.stringify({ tool, error: error instanceof Error ? error.message : String(error) }));
    return toolError(
      `The notes store could not complete ${tool} right now. Try the same call again in a moment; ` +
        "if it keeps failing, tell the user the notes service is unavailable.",
    );
  }
}
