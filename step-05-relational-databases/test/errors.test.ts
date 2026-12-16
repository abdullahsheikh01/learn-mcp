import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { InvalidCursorError, notePrefix } from "../src/notes/store";
import { withErrorHandling } from "../src/tools/errors";
import { callTool, defaultOwner, warmUp } from "./mcp";

describe("errors from the store", () => {
  beforeAll(warmUp, 120_000);

  it.each([
    ["is not JSON", "not json {"],
    ["has the wrong shape", JSON.stringify({ hello: "world" })],
  ])("get_note explains a stored record that %s", async (_label, value) => {
    const id = crypto.randomUUID();
    // Written under the test user's own prefix, where get_note looks.
    await env.NOTES.put(`${notePrefix(await defaultOwner())}${id}`, value);

    const response = await callTool("get_note", { id });
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("can't read");
    expect(response.result?.content[0]?.text).toContain("delete_note");

    // ...and the advice works: delete_note removes the unreadable record.
    const deleted = await callTool("delete_note", { id });
    expect(deleted.result?.isError).toBeFalsy();
  });
});

describe("list_notes with unreadable entries", () => {
  beforeAll(warmUp, 120_000);

  it("says more notes exist when a page holds only unreadable entries", async () => {
    // KV lists keys in order, so these all-zero ids come first in the user's
    // own prefix. They have no
    // metadata, so list_notes skips them and the first page is empty.
    const prefix = notePrefix(await defaultOwner());
    await env.NOTES.put(`${prefix}00000000-0000-4000-8000-000000000001`, "x");
    await env.NOTES.put(`${prefix}00000000-0000-4000-8000-000000000002`, "x");
    await callTool("create_note", { title: "After", account: "Later Co", kind: "general", body: "Comes after." });

    const first = await callTool<{ notes: unknown[]; cursor?: string }>("list_notes", { limit: 2 });
    expect(first.result?.structuredContent?.notes).toHaveLength(0);
    expect(first.result?.structuredContent?.cursor).toBeTypeOf("string");
    expect(first.result?.content[0]?.text).toContain("More notes exist");
    expect(first.result?.content[0]?.text).not.toContain("No more notes");
  });
});

describe("withErrorHandling", () => {
  it("passes a successful result through unchanged", async () => {
    const result = { content: [{ type: "text" as const, text: "ok" }] };
    await expect(withErrorHandling("list_notes", async () => result)).resolves.toBe(result);
  });

  it("tells the model to restart paging when the cursor is bad", async () => {
    const result = await withErrorHandling("list_notes", async () => {
      throw new InvalidCursorError();
    });
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("without a cursor");
  });

  it("turns an unexpected failure into a safe retry message without internals", async () => {
    const result = await withErrorHandling("create_note", async () => {
      throw new Error("KV PUT failed: 10013 internal shard xyz");
    });
    expect(result).toMatchObject({ isError: true });
    const text = JSON.stringify(result);
    expect(text).toContain("Try the same call again");
    expect(text).not.toContain("shard xyz"); // internals stay in the logs
  });
});
