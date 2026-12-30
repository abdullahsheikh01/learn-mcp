/**
 * Tool errors the model can act on.
 *
 * A thrown error reaches the model as a vague failure, or not at all. A result
 * with `isError: true` and a message that names the next step lets the model
 * fix the call itself, or tell the user what is wrong.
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
    // Unexpected (for example Neon unreachable, or a dropped connection). Log
    // the details for us, never the SQL or connection string, and give the
    // model a safe message without internals.
    console.error(JSON.stringify({ event: "tool_error", tool, error: error instanceof Error ? error.message : String(error) }));
    return toolError(
      `The sales database could not complete ${tool} right now. Try the same call again in a moment; ` +
        "if it keeps failing, tell the user the sales data is unavailable.",
    );
  }
}

/**
 * The 403-style refusal for a member who calls an admin tool. The role was read
 * from the database on THIS request, so a demoted admin is refused at once.
 * Returns null when the caller may go on.
 */
export function requireAdmin(role: "admin" | "member", what: string) {
  if (role === "admin") return null;
  return toolError(`Forbidden (403): only company admins can ${what}, and you are a member. Tell the user to ask an admin of their company.`);
}
