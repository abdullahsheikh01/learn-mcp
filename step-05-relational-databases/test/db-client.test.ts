import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";

describe("withDb", () => {
  // The point of the error listener and the try/finally: a database that
  // can't be reached gives the caller an ordinary rejected promise it can turn
  // into a recoverable tool error, never an uncaught exception.
  it("turns a refused connection into a normal error", async () => {
    let ranQuery = false;
    await expect(
      withDb(async (db) => {
        ranQuery = true;
        return db.query("SELECT 1");
      }),
    ).rejects.toThrow();
    expect(ranQuery).toBe(false);
  });
});
