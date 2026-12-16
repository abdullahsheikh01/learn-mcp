import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createNote, type Note } from "../src/notes/store";
import { listNoteResources } from "../src/resources/notes";
import { callTool, defaultOwner, openListen, request, warmUp } from "./mcp";

interface Resource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}
interface ListResources {
  resources: Resource[];
  nextCursor?: string;
}
interface ReadResource {
  contents: { uri: string; mimeType?: string; text?: string }[];
}
interface PromptInfo {
  name: string;
  arguments?: { name: string; required?: boolean }[];
}
interface GetPrompt {
  messages: { role: string; content: { type: string; text: string } }[];
}

const sample = {
  title: "Price list requested",
  account: "Karachi Foods",
  kind: "follow_up",
  body: "Spoke to Ali. Wants the new price list by Friday.",
};

/** Follows nextCursor until the last page, as a client would. */
async function listAllResources(): Promise<{ resources: Resource[]; pages: number }> {
  const resources: Resource[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await request<ListResources>("resources/list", cursor ? { cursor } : {});
    expect(page.error).toBeUndefined();
    expect(page.result!.resources.length).toBeLessThanOrEqual(50); // one page stays small
    resources.push(...page.result!.resources);
    cursor = page.result!.nextCursor;
    pages++;
  } while (cursor);
  return { resources, pages };
}

describe("notes as resources", () => {
  beforeAll(warmUp, 120_000);

  it("advertises resources and prompts, without promising resource list-changed notifications", async () => {
    const discover = await request<{ capabilities: Record<string, Record<string, unknown>> }>("server/discover");
    // false until step 11 delivers the notification; with true, Claude kept
    // its saved resource list and never showed new notes.
    expect(discover.result?.capabilities.resources).toMatchObject({ listChanged: false });
    expect(discover.result?.capabilities.prompts).toBeDefined();
  });

  it("lists the note://{id} template", async () => {
    const templates = await request<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list");
    expect(templates.result?.resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists each note as its own resource with a readable name, and reads it back", async () => {
    const created = await callTool<Note>("create_note", sample);
    const note = created.result!.structuredContent!;
    const uri = `note://${note.id}`;
    // create_note links to the new resource.
    expect(created.result?.content.some((c) => c.type === "resource_link")).toBe(true);

    const { resources } = await listAllResources();
    const listed = resources.find((r) => r.uri === uri);
    expect(listed).toBeDefined();
    expect(listed!.name).toBe(`Karachi Foods (${note.createdAt.slice(0, 10)})`);
    expect(listed!.title).toContain(sample.title);
    expect(listed!.mimeType).toBe("text/markdown");
    expect(listed!.description).toBe("A follow-up note for Karachi Foods.");

    const read = await request<ReadResource>("resources/read", { uri }, uri);
    expect(read.error).toBeUndefined();
    expect(read.result?.contents[0]?.uri).toBe(uri);
    expect(read.result?.contents[0]?.text).toContain(sample.body);
    expect(read.result?.contents[0]?.text).toContain(sample.account);

    await callTool("delete_note", { id: note.id });
    const after = await listAllResources();
    expect(after.resources.some((r) => r.uri === uri)).toBe(false);
  });

  it('describes an email note as "An email note", not "A email note"', async () => {
    const created = await callTool<Note>("create_note", { ...sample, kind: "email" });
    const uri = `note://${created.result!.structuredContent!.id}`;
    const listed = (await listAllResources()).resources.find((r) => r.uri === uri);
    expect(listed?.description).toBe("An email note for Karachi Foods.");
    await callTool("delete_note", { id: created.result!.structuredContent!.id });
  });

  it("pages through many notes with a cursor, listing every note exactly once", async () => {
    // Written straight to KV: 60 notes through the tool would make the test slow.
    const ids = new Set<string>();
    const store = { kv: env.NOTES, owner: await defaultOwner() };
    for (let i = 0; i < 60; i++) {
      const note = await createNote(store, { title: `Bulk ${i}`, account: "Paging Co", kind: "general", body: "x" });
      ids.add(`note://${note.id}`);
    }

    const { resources, pages } = await listAllResources();
    expect(pages).toBeGreaterThan(1); // more than one page of 50
    const uris = resources.map((r) => r.uri);
    expect(new Set(uris).size).toBe(uris.length); // no note listed twice
    for (const uri of ids) expect(uris).toContain(uri); // no note missed
  }, 30_000);

  // EXPECTED TO FAIL until step 11. The listen stream opens and is
  // acknowledged, but no notification arrives, because onNotesChanged in
  // src/index.ts is turned off on purpose. With notify on, create_note
  // published from its own request and Workers refused to write to a stream
  // a different request opened ("Cannot perform I/O on behalf of a different
  // request"), so nothing was delivered and an unhandled rejection was thrown.
  // Delivery needs one owner for every listen stream, such as a Durable
  // Object that holds the streams and receives each change (step 11).
  // `it.fails` passes while the body fails, so when delivery starts working
  // this test turns red: switch it back to `it` then.
  it.fails("sends resources list-changed on an open listen stream when a note is created or deleted", async () => {
    const stream = await openListen();
    try {
      expect(await stream.next()).toBe("notifications/subscriptions/acknowledged");

      const created = await callTool<Note>("create_note", sample);
      expect(await stream.next()).toBe("notifications/resources/list_changed");

      await callTool("delete_note", { id: created.result!.structuredContent!.id });
      expect(await stream.next()).toBe("notifications/resources/list_changed");

      // Deleting a note that doesn't exist changes nothing, so nothing is sent.
      await callTool("delete_note", { id: "3f2b8c1e-9a4d-4c2e-8f1a-2b3c4d5e6f70" });
      expect(await stream.next(500)).toBe("timeout");
    } finally {
      await stream.close();
    }
  });

  it("answers a missing note and a bad id with -32602", async () => {
    const missing = "note://3f2b8c1e-9a4d-4c2e-8f1a-2b3c4d5e6f70";
    expect((await request("resources/read", { uri: missing }, missing)).error?.code).toBe(-32602);

    const notAnId = "note://not-a-uuid";
    expect((await request("resources/read", { uri: notAnId }, notAnId)).error?.code).toBe(-32602);
  });

  it("answers a cursor KV rejects with -32602", async () => {
    // Local KV accepts any cursor, so this stub rejects it the way production
    // KV does (the same approach as the list_notes cursor test).
    const rejectingKv = {
      list: async () => {
        throw new Error("Invalid cursor");
      },
    } as unknown as KVNamespace;
    const store = { kv: rejectingKv, owner: { orgId: "org-1", userId: "user-1" } };
    await expect(listNoteResources(store, "made-up-cursor")).rejects.toMatchObject({ code: -32602 });
  });
});

describe("summarize_notes prompt", () => {
  beforeAll(warmUp, 120_000);

  it("is listed with one optional account argument", async () => {
    const list = await request<{ prompts: PromptInfo[] }>("prompts/list");
    const prompt = list.result?.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "account", required: false })]);
  });

  it("builds one user message that points the model at the notes tools", async () => {
    const all = await request<GetPrompt>("prompts/get", { name: "summarize_notes" }, "summarize_notes");
    expect(all.error).toBeUndefined();
    expect(all.result?.messages).toHaveLength(1);
    expect(all.result?.messages[0]?.role).toBe("user");
    expect(all.result?.messages[0]?.content.text).toContain("list_notes");
    expect(all.result?.messages[0]?.content.text).toContain("all customer accounts");

    const one = await request<GetPrompt>(
      "prompts/get",
      { name: "summarize_notes", arguments: { account: "Karachi Foods" } },
      "summarize_notes",
    );
    expect(one.result?.messages[0]?.content.text).toContain('"Karachi Foods"');
  });

  it("treats a blank account, as some prompt forms send, as all accounts", async () => {
    const blank = await request<GetPrompt>(
      "prompts/get",
      { name: "summarize_notes", arguments: { account: "  " } },
      "summarize_notes",
    );
    expect(blank.error).toBeUndefined();
    expect(blank.result?.messages[0]?.content.text).toContain("all customer accounts");
  });

  it("rejects an account longer than the notes allow", async () => {
    const tooLong = await request(
      "prompts/get",
      { name: "summarize_notes", arguments: { account: "x".repeat(81) } },
      "summarize_notes",
    );
    expect(tooLong.error?.code).toBe(-32602);
  });
});
