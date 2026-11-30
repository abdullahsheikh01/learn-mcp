import { beforeAll, describe, expect, it } from "vitest";
import type { Note } from "../src/notes/store";
import { callTool, warmUp } from "./mcp";

describe("stateless /mcp server", () => {
  beforeAll(warmUp, 120_000);

  it("handles 20 concurrent create_note calls, each saving its own note", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Customer-${String(i + 1).padStart(2, "0")}`);

    // Fire all 20 at once, so the requests overlap inside the same isolate.
    const responses = await Promise.all(
      accounts.map((account) =>
        callTool<Note>("create_note", { title: "Intro call", account, kind: "call", body: `Called ${account}.` }),
      ),
    );

    const ids = new Set<string>();
    responses.forEach((response, i) => {
      const account = accounts[i]!;
      expect(response.error).toBeUndefined();
      expect(response.result?.isError).toBeFalsy();
      expect(response.result?.structuredContent?.account).toBe(account);
      ids.add(response.result?.structuredContent?.id ?? "");

      // No other request's account leaked into this response.
      const text = response.result?.content[0]?.text ?? "";
      for (const other of accounts) {
        if (other !== account) expect(text).not.toContain(other);
      }
    });
    expect(ids.size).toBe(20); // every note got its own id

    // Each note was written to KV, not to memory, and reads back by its id.
    for (const response of responses) {
      const id = response.result?.structuredContent?.id;
      const read = await callTool<Note>("get_note", { id });
      expect(read.result?.structuredContent?.id).toBe(id);
    }
    // 40 requests in all: more than Vitest's 5 s default when other test
    // files run in parallel.
  }, 30_000);
});
