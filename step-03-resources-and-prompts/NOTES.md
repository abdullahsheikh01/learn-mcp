# Step 03 notes: resources and prompts

Live `/mcp` URL: https://learn-mcp-step-03.abdullah6601.workers.dev/mcp

**Done when:** every note is listed as a `note://` resource that I can attach in Claude, the `summarize_notes` prompt runs in Claude with or without an account, NOTES.md records how ChatGPT shows resources and prompts today, and all tests pass on the deployed version.

> The "Done when" line and the sections from "The three primitives" to "Suggestions" were written with Claude, following the step's prompts 4 and 5. "My own understanding", "Testing in Claude and ChatGPT" and "What I learned" at the end are written by me.

## The three primitives and who controls them

| Primitive | Who decides when it is used | In this server |
| --- | --- | --- |
| Tool | The **model** | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The **application** (the user, through the app's attach menu) | Every note at `note://{id}`, as Markdown |
| Prompt | The **user** (slash menu) | `summarize_notes`, with an optional `account` |

## Design decisions

- **Step 03 has its own KV namespace** (`learn-mcp-step-03-notes`), with the same `NOTES` binding, so the code didn't change. Before, it shared step 02's namespace, so deleting a note while testing step 03 would also remove it from step 02, which may still be graded. There's no `"remote": true`, so `npm run dev` and `npm test` use a local copy and never write to the live notes.

- **Every note is listed as its own resource**, not only through the `note://{id}` template, so notes appear in a client's attach menu. The name is the account and date, e.g. `Karachi Foods (2026-11-30)`, and the title adds the note's headline.
- **`resources/list` is paged with a cursor**, 50 notes per page, the same way `list_notes` pages. The SDK's built-in `resources/list` ignores cursors, so the server replaces that one handler and passes KV's cursor through as `nextCursor`.
- **Errors follow the spec.** A missing note, a bad id or a bad cursor returns `-32602`, never an empty result.
- **`account` instead of `tag`.** The step suggests a `tag` argument, but notes have no tags; they are grouped by customer account. Adding tags would change the data and use the 1,024-byte KV metadata budget, so the prompt filters by account instead.
- **List-changed notifications: turned off on purpose until step 11.** The step asks for `handler.notify.resourcesChanged()` when a note is created or deleted. `create_note` and `delete_note` still call an `onNotesChanged` hook after a real change, but in `src/index.ts` that hook is a no-op for now.
  - **Why only an open listen stream:** the 2026-07-28 spec has no protocol sessions, so a server can only push a message to a client that is holding a `subscriptions/listen` stream open. `notify` publishes on the handler's in-memory event bus, which only knows the streams in that one handler.
  - **Why it is off:** on Workers, `notify` delivered nothing and threw an error. The listen stream belongs to the request that opened it, and Workers refuse to let another request (here, `create_note`) write to it: "Cannot perform I/O on behalf of a different request". The stream opened and was acknowledged, but `list_changed` never arrived, and each write while a client listened raised an unhandled rejection that would be logged in production.
  - **Why that is fine for this step:** list-changed is only a hint to list again, and clients re-list when they open the attach menu or reconnect anyway, so no data is lost.
  - **The fix comes later:** one owner for every listen stream, such as a Durable Object that holds the streams and receives each change (step 11). The hook then sends changes to it, and the listen test, marked `it.fails` until then, switches back to `it`.
  - **How this was found:** in the workerd tests (`test/resources-prompts.test.ts`), which run in the same runtime as production. It has **not yet been checked on the deployed Worker**.
  - **Effect in Claude, and the fix:** the SDK advertised `resources: { listChanged: true }` automatically, which tells a client "keep your saved list; I'll notify you when it changes". In claude.ai, notes created after connecting never appeared in the **+ → Plugins** attach menu (it showed 2 of the 3 notes). Live Worker logs (`wrangler tail`) showed Claude sent **no request at all** when the menu opened, and reconnecting the connector refreshed the list only once. The server now reports `listChanged: false` for resources, so it no longer promises notifications it can't send. It goes back to `true` in step 11.
  - **Tested after that fix:** Claude still didn't show a new note until I disconnected and reconnected the connector, or refreshed its tool list. So `listChanged: false` keeps the server honest, but it doesn't change Claude's behaviour: Claude reads a connector's resource list when it connects and keeps it until the connection or tool list is refreshed. For the screenshots, add the notes first, then refresh the connector.

## The summarize_notes prompt

- **One optional argument, `account`**, instead of the step's `tag`, because notes are grouped by customer account and have no tags. A blank value means all accounts, because some clients' prompt forms send `""` for an empty field.
- **It only builds a message.** It reads no notes: the message tells the model to page through `list_notes`, keep the last 7 days, read bodies with `get_note` or from attached `note://` resources, and summarize by account without inventing anything. So the summary always uses the latest notes, and the prompt stays tiny.

## Why MCP prompts are rarely used today

Prompts are still in the 2026-07-28 spec and not deprecated, but few servers ship them:

- **The user has to know it exists.** A prompt does nothing until a person finds it in a slash menu and picks it. If they forget, or don't know to look, it's never used.
- **Clients show them differently, or not at all.** Each client decides whether and how to show prompts, so the same server feels different in Claude, ChatGPT and other hosts.
- **It's a one-shot message.** A prompt drops text into the chat at the start. It can't guide the model halfway through a task when the need actually comes up.

## How a skill served over MCP (step 10) differs

| | Prompt | Skill over MCP |
| --- | --- | --- |
| **Who picks it** | The **user**, from a menu | The **model**, when the task matches the skill's short description |
| **When it loads** | Up front, when the user runs it | On demand: only the name and description are visible at first, and the full instructions are read (as a `skill://` resource) when needed |
| **Across clients** | Depends on each client's prompt UI | Read through standard resource requests, so it doesn't need a special menu |

Skills work better across clients because they don't rely on a person and a menu. They load only when relevant, so a server can offer several detailed procedures without filling the model's context up front. That's why step 10 uses skills for reusable know-how, and this step keeps prompts small.

## Tool, resource or prompt? Feature review

Every feature the server offers, what it is, and why (two lines each).

**`list_notes`: tool**
The model decides when it needs to find notes, and passes a limit and cursor it chooses.
It's read-only and paged, so it's safe for the model to call as often as it needs.

**`get_note`: tool**
The model reads a note's body when a task needs it, such as while summarizing.
The same note is also a resource, but a tool is what the model can call itself in every client.

**`create_note`: tool**
It writes data, and only tools can change anything: resources and prompts are read-only.
The model calls it when the user asks to log a call, meeting, email or follow-up.

**`delete_note`: tool**
It removes data for good, so it's a tool marked `destructiveHint: true`.
Clients can then ask the user to confirm before the model runs it.

**`note://{id}` template: resource**
It tells clients the address pattern for one note, and routes every `note://` read to one handler.
A read returns the note as Markdown, or `-32602` for a missing note or a bad id.

**Every note in `resources/list`: resource**
Each note is listed by account and date, so the user can pick it from the client's attach menu.
The app or user chooses what to attach, which is the control the reps asked for.

**`summarize_notes`: prompt**
A manager starts the same weekly task on purpose, from the slash menu, optionally for one account.
It only builds a message and points the model at the tools and resources, so it always uses the latest notes.

**Server instructions: none of the three**
A short description of the server that clients may show the model, saying what the notes are for.
It describes the server and never tells the model how to behave.

**List-changed hook (`onNotesChanged`): none of the three**
A notification about resources, not a primitive itself, called after a note is created or deleted.
It's a no-op on purpose until step 11, because on Workers it can't reach the listen stream.

### Suggestions

1. **Add an account-level resource (new resource).** Stockroom's ask is to attach *an account's* notes, but today a rep attaches notes one at a time. A template such as `account://{name}/notes`, returning that account's notes as one Markdown document, would match the ask better.
2. **Add an optional `account` filter to `list_notes` (stays a tool).** Today the model pages through every note and filters by account itself, which costs tokens on a large store. The server could filter each page before returning it.
3. **Move the weekly-summary procedure into a skill (step 10).** Keep `summarize_notes` small for now. A skill lets the model use the same procedure even when nobody picks the prompt.
4. **Give the list-changed hook a real owner (step 11).** A Durable Object that holds the listen streams, so the hook can be turned back on.
5. **Nothing should move from tool to resource.** `get_note` duplicates the `note://` resource on purpose: one is the model's choice, the other the user's, and some clients only let the model use tools.

## My own understanding

My own understanding says that I learned ChatGPT how to use resources and what is the main purpose of resources. Instead of doing the steps in step 2 and how prompts works and help users to get a start with the uh, ask they want.

## Testing in Claude and ChatGPT

in Claude. I found it does not refresh resources. Still, we say it to refresh until until we refresh tools. And in ChatGPT, there is no not menu like Claude. so we have to say it to do it and to use prompts.
## What I learned
I learned how to create MCP servers with resources, and I also use a new KV instead of the step 2. And redeploy it for it. So I can now create MCP servers with prompts, resources, tools, having a proper tool description and proper error descriptions.