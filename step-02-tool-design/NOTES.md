Live MCP URL: https://learn-mcp-step-02.abdullah6601.workers.dev/mcp

# Step 02 notes: Designing good tools

**Done when:** the four notes tools save to Workers KV, the model picks the right one in Claude and ChatGPT, and every test passes.

## What I built

I built a mcp server that works with Workers KV(shared memory of key-value) across copies. It has four tools:
- Create Note: It creates notes in specific kinds takes arguments and then save the note in Workers KV.
- Delete Notes: It takes ID from the client, and then delete that specific notes from Worker KV.
- List Notes: Give Summary of each note in the Workers KV, 50 at a time.
- Get Note: It takes the ID as teh argument and then return that specific note with its fields.

## Choices I made and why

In my own words. Some choices to explain:
### Why the notes are in Workers KV and not in the Worker's memory? 
Because the another copy like Copy B can get the second request, a worker's memory not shared across workers and Workers KV(key-value) shared across workers which justify this choice.
### Why `kind` is an enum (call, meeting, email, follow_up, general)
Because users that are using connector wants notes for call, meeting, email, follow_up, general. They can get different kinds of notes when they want. If there will no enum, models will save in kind what they will like causing hard to find what the user wants at read time.
### Why `list_notes` returns summaries without the body
Because it makes the context small, cheaper and fast for servers. It helps clients to know what specific note they want. It is also better for making table of notes.
###
 Why `delete_note` is marked destructiveHint and the read tools readOnlyHint
Because Delete Note deletes data permenantly and read tools just read the data, it helps to client sort tools accordingly and know what the tool does helping to choose tool also especially in case of confusion. It also helps to mark the permissions like Read, Write, delete etc.
### Why errors return isError with a next step instead of throwing
It helps to client to make thier request better before trying again.

### Why the create_note description changed (dropping "remember") after the first test
Because Testing was showing that claude were preferring memory notes instead of connector notes, but after changed it does not prefer connector tool over built-in memory feature.


## What I found in testing

- Claude saved "Log this…" to its own memory until I said "Stockroom notes" (claude.png) as it choose connector when named "stockroom notes".
- client asked me to approve delete_note, it say me to yes before deleting the note.
- What tool-design-comparison.md showed about the bad `save` tool is that good tool design give proper schema and define fields which will get in request. 

## Known gaps

- **No sign-in yet.** Anyone with the URL can read, create and delete every note. Sign-in (Better Auth) and per-user notes come in step 04, so the security grade stayed at 9.0 in the end-of-step review.

## Files

- `src/index.ts`: creates the handler once, and a new `McpServer` per request with server `instructions`; passes the `NOTES` KV binding to the tools.
- `src/notes/store.ts`: the only code that reads and writes KV. Keys are `note:<uuid>`; the full note is the value and a summary (no body) is the key's metadata.
- `src/tools/`: one file per tool (`list-notes.ts`, `get-note.ts`, `create-note.ts`, `delete-note.ts`), plus `schemas.ts` (shared input schemas and error messages) and `errors.ts` (`toolError` and `withErrorHandling`).
- `src/tools/bad/save.ts`: a deliberately bad version of `create_note`, **not registered**, for the comparison in `tool-design-comparison.md`.

## The tools

| Tool | Input | Annotations |
| --- | --- | --- |
| `list_notes` | `limit` 1–50 (default 20), optional `cursor` | readOnly, idempotent |
| `get_note` | `id` (UUID) | readOnly, idempotent |
| `create_note` | `title` (1–100), `account` (1–80), `kind` (enum), `body` (1–2,000), all required | not idempotent |
| `delete_note` | `id` (UUID) | destructive, idempotent |

## Run locally

```bash
npm install
npm run dev        # http://localhost:8787/mcp
```

Inspect it with the MCP Inspector (in a second terminal), with transport **Streamable HTTP** and URL `http://localhost:8787/mcp`:

```bash
npx @modelcontextprotocol/inspector@2.17.0
```

Local dev and tests use a local KV store, so they don't touch the deployed notes.

## Test

```bash
npm run typecheck  # wrangler types, then tsc for src/ and test/
npm test           # Vitest inside workerd (@cloudflare/vitest-plugin)
```

19 tests in three files:

- `test/stateless.test.ts`: 20 concurrent `create_note` calls each save their own note, and each reads back from KV.
- `test/notes.test.ts`: create, read, list and delete; paging with a cursor; invalid input returns a tool error that names the fix; Urdu and Chinese text fit at the full length limits; list titles are labelled as user-written data; the `create_note` description doesn't say "remember".
- `test/errors.test.ts`: an unreadable stored note returns a clear error; a page of only unreadable entries still says more notes exist; a bad cursor and an unexpected failure become safe messages.

## Deploy

```bash
npx wrangler kv namespace create NOTES   # once; the id goes in wrangler.jsonc
npm run deploy
```

The Worker is `learn-mcp-step-02`, bound to the `NOTES` KV namespace. Step 01 stays live as its own Worker.

## Connect clients

- **claude.ai / Claude Desktop:** Settings → Connectors → Add custom connector, the `/mcp` URL, **No sign-in**. Switch it on in the chat's **+** menu.
- **ChatGPT:** Settings → Plugins → developer mode on → Create, the `/mcp` URL, **No authentication**, then `@learn-mcp-step-02` in a chat.

## Screenshots (claude.ai)

- `claude.png`: prompt 1, memory first, then `create_note` (kind: call) for Karachi Foods once "Stockroom notes" was named
- `claude-2.png`: prompt 2, `create_note` (kind: follow_up) for Lahore Traders
- `claude-3.png`: prompt 3, `list_notes` called once, showing both notes
- `claude-4.png`: prompt 4, `get_note` with the real id from the earlier list
- `claude-5.png`: prompt 5, `delete_note` on the Lahore Traders note only, run after Claude asked me to confirm and I said yes
- `claude-6.png`: extra check, an email draft read the notes but created none

## Screenshots (ChatGPT)

- `chatgpt.png`: prompts 1 and 2, `create_note` for Multan Traders (call) and Faisalabad Textiles (follow_up)
- `chatgpt-2.png`: prompt 3, `list_notes`; it still showed Lahore Traders, deleted earlier in Claude (KV eventual consistency)
- `chatgpt-3.png`: prompt 4, correct answer about Bilal (no tool call visible)
- `chatgpt-4.png`: prompt 5, `delete_note` on Faisalabad Textiles only
- `chatgpt-5.png`: extra check, a WhatsApp draft with no note created

## Versions (pinned)

`agents` 0.34.1, `@modelcontextprotocol/server` 2.4.0, `zod` 4.6.7, `wrangler` 4.169.0, TypeScript 7.0.2, Vitest 5.1.2, `@cloudflare/vitest-plugin` 1.10.0. `compatibility_date` is 2026-11-29, the day this step was created, with no `nodejs_compat` flag.
