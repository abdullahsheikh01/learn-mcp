# Tool design: a bad `save` vs a good `create_note`

The model never reads our code. It picks a tool, and fills in its arguments, only from what the server sends in `tools/list`: the name, the description, the input schema and the annotations. Both tools below try to do the same job, saving a note about a customer account. Here is roughly what the model sees for each.

**Bad: [`src/tools/bad/save.ts`](src/tools/bad/save.ts)** (not registered, so it is never deployed)

```json
{ "name": "save",
  "inputSchema": { "type": "object", "properties": { "data": {}, "type": { "type": "string" } } } }
```

**Good: [`src/tools/create-note.ts`](src/tools/create-note.ts)**

```json
{ "name": "create_note",
  "title": "Save an account note",
  "description": "Save a new note about a customer account, such as a call, meeting, email or follow-up. Use this when the user asks you to note, record, log or remember something about a customer. …",
  "inputSchema": { "required": ["title", "account", "kind", "body"],
    "properties": {
      "title":   { "type": "string", "minLength": 1, "maxLength": 100, "description": "A short headline…" },
      "account": { "type": "string", "minLength": 1, "maxLength": 80,  "description": "The customer account…" },
      "kind":    { "enum": ["call", "meeting", "email", "follow_up", "general"], "description": "What the note records…" },
      "body":    { "type": "string", "minLength": 1, "maxLength": 2000, "description": "The note itself…" } } },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false } }
```

## Side by side

| | Bad `save` | Good `create_note` | Why it changes the model's behaviour |
| --- | --- | --- | --- |
| **Name** | `save` | `create_note` | "Save" could mean a file, a setting or a draft, so the model may call it for the wrong request, or skip it when the user says "log this call". A verb plus a noun says exactly what it acts on. |
| **Description** | None | What it does, when to use it, what it returns, and that there is no edit tool | With no description the model guesses from the name alone. "Use this when the user asks you to note, record, log or remember something about a customer" matches real requests. |
| **Inputs** | `data` of any type, optional free-text `type` | Four required, described fields with length limits | Given `data: any`, the model invents a shape: sometimes a string, sometimes `{ "customer": … }`, sometimes `{ "name": … }`. The same request saves differently each time, and nothing can read the notes back reliably. Named fields with examples tell it exactly what to send. |
| **Choices** | `type` is free text: "Call", "phone", "call log"… | `kind` is an enum of five values | An enum turns a guess into a pick from a list, so later filtering by kind works. |
| **Required fields** | None | All four | Without `required`, the model can save a note with no account. The good schema makes it ask the user, or fail with `account: is required.` |
| **Annotations** | None | All four hints set | With no hints, clients must assume the worst (destructive, outside world), so Claude and ChatGPT warn the user as if a save were a delete. |
| **Result** | `"ok"` | A short summary plus `structuredContent` with the new `id` | With only "ok", the model can't tell the user what was saved, or call `get_note` or `delete_note` on it afterwards. |
| **Errors** | Throws `"bad input"` | `isError` with the field and the fix, e.g. `title: can't be empty or only spaces.` | A thrown error gives the model nothing to fix. A clear message lets it correct the call on its own and retry. |
| **Storage** | Key `note:<timestamp>`, any shape | Key `note:<uuid>`, checked shape plus metadata | Bad notes don't fit `get_note`'s UUID id or `list_notes`' summaries, so they quietly disappear from the other tools, and two saves in the same millisecond overwrite each other. |

## Why the good version gets called correctly more often

1. **The right tool is chosen.** A precise name and a "use this when…" description match the words users actually say, and the model doesn't use the tool for unrelated jobs.
2. **The right arguments are sent.** Required, described, limited fields and an enum leave the model little room to invent a shape, so the same request produces the same call every time.
3. **Mistakes fix themselves.** When a call is still wrong, the schema rejects it at once with a message that says how to fix it, so the model retries correctly instead of failing or saving bad data.
4. **The next call works.** The structured result returns the new `id`, so follow-ups like "show me that note" or "delete it" reach the right note.
5. **Clients treat it safely.** Honest annotations let Claude and ChatGPT confirm only what needs confirming.

## Try it yourself

To see the difference in a client, register `registerBadSave(server, notes)` in `src/tools/index.ts` for a local run only. Connect the MCP Inspector or a tunnel, ask "Log that I called Ali at Karachi Foods, he wants the price list by Friday" a few times, and compare the arguments sent to `save` and to `create_note`. Remove the registration before you deploy.
