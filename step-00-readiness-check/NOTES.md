# Step 00: Readiness Check — My Notes

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.18.1 (24 or later required: OK) |
| npm | 11.16.0 |
| git | 2.43.0 |
| Wrangler (`npx wrangler`) | 4.169.0 |

## Results

First attempt on 27 Nov 2026; second attempt (new questions on the same skills) on 28 Nov 2026.

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending (commit, tag and push in GitHub Desktop) | |
| 2. The terminal | Yes, on the second attempt. First attempt: couldn't explain why a new terminal loses the variable | 14.7 "Where does the key go?", field guide F0 |
| 3. Reading TypeScript | Yes, on the second attempt. First attempt: said `safeParse` throws a type error; it returns `success: false` instead | 14.4 Data models and schemas |
| 4. HTTP, JSON and APIs | Yes, first attempt | |
| 5. SQL basics | Yes, on the second attempt. First attempt: couldn't predict the query result, and missed that `orders.id` is also a primary key | 19.2, 19.3 blocks 2 and 3 |
| 6. Keeping secrets safe | Yes, on the second attempt. First attempt: said `.env` instead of `.dev.vars`, and didn't name `wrangler secret put` | 14.7, field guide F0, F1 and F6 |
| 7. Working with Claude in a Claude project | Yes, first attempt (in the Code tab of Claude Desktop, the fallback). I started `build-mcp-server` myself; it answered "remote Streamable HTTP" without editing any files, and I checked its list of permissions against my app settings | |

## Points to remember

- An environment variable lives only in the terminal that set it and the programs started from it. To keep it, add the `export` line to `~/.bashrc`.
- Zod: `parse` throws an error on bad data, while `safeParse` returns `{ success: false, error }` and never throws.
- Secrets: real values go in `.dev.vars` (ignored by git), and a `.dev.vars.example` with placeholders is committed. In production, use `npx wrangler secret put <NAME>`. If a key leaks, rotate it first (make a new key and revoke the old one), because a public fork may already have been copied.
