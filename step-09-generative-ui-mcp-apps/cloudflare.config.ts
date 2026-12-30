import { bindings, defineConfig } from "cf/config";
// Imported (not named as a string) so the generated types know the Worker's
// exports, which the tests call as exports.default.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The connector's local connection string (a password), kept out of this file.
// Variables that are already set (by the tests, or your shell) win over the file.
try {
	process.loadEnvFile(".dev.vars.connector");
} catch {
	// No file yet: `npm run db:connector` writes it.
}

// Filled in after `npx cf hyperdrive create` for this step's production branch.
const HYPERDRIVE_ID = "174147c4f29b4ac890144dd76b5758cd";

// The enterprise tier's own Neon database, through its own Hyperdrive config
// (created the same way, from that database's connector role).
const HYPERDRIVE_DEDICATED_1_ID = "c9e8dae27e0f4c8e836477728e2fc456";

// The Worker's configuration, read by the Cloudflare CLI (`cf dev`, `cf deploy`),
// Cloudflare's Vite plugin and the Vitest plugin. Converted from step 04's
// wrangler.jsonc with `cf migrate`.
export default defineConfig({
	worker: {
		// Each step deploys as its own Worker so earlier steps stay live for grading.
		name: "learn-mcp-step-09",
		// The day this step was created, in UTC. No "nodejs_compat" flag: Node.js
		// compatibility is on by default for compatibility dates from 2026-08-04.
		compatibilityDate: "2026-12-22",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// This server's own address. Tokens are issued by it and for it, so it
			// must be exactly the URL clients connect to, with no trailing slash.
			// `npm run dev` overrides it with BETTER_AUTH_URL=http://localhost:8787
			// in .dev.vars (see .dev.vars.example), and the tests set their own.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.abdullah6601.workers.dev"),
			// Comma-separated redirect URIs an AI app may use after sign-in
			// (src/auth/redirect-uris.ts): Claude's callback and ChatGPT's stable
			// one (ChatGPT uses it because Better Auth returns RFC 9207's `iss`).
			ALLOWED_REDIRECT_URIS: bindings.text("https://claude.ai/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect"),
			// A secret, never a text value: `.dev.vars` locally, and
			// `npx cf workers secrets update BETTER_AUTH_SECRET` (run by you, in
			// your own terminal) for the deployed Worker.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon, through Cloudflare Hyperdrive: it keeps a pool of real
			// connections to Neon open, so each short request connects fast and Neon
			// never runs out of connections. The Worker connects as the
			// least-privilege role stockroom_connector (migration 0005), which can't
			// change the schema and can't skip row-level security. It holds no
			// connection string of its own: Hyperdrive supplies one per request.
			//
			// The id comes from `npx cf hyperdrive create` (run by you, because the
			// request holds the connector's password; query caching is OFF for it,
			// see docs/cloudflare-cli-with-your-agent.md). Not a secret.
			// Locally, `cf dev` connects to the connection string in HYPERDRIVE_LOCAL_URL
			// (the connector role on your DEV branch, written by `npm run db:connector` into the
			// git-ignored .dev.vars.connector); the tests set it themselves.
			HYPERDRIVE: bindings.hyperdrive({
				id: HYPERDRIVE_ID,
				dev: { connectionString: process.env.HYPERDRIVE_LOCAL_URL },
			}),
			// A dedicated database for one enterprise company (src/db/router.ts picks
			// it from the `tenants` table). Same schema, same role, same policies.
			HYPERDRIVE_DEDICATED_1: bindings.hyperdrive({
				id: HYPERDRIVE_DEDICATED_1_ID,
				dev: { connectionString: process.env.HYPERDRIVE_DEDICATED_1_LOCAL_URL },
			}),
			// Workers AI: runs the embeddings model (bge-m3) beside the Worker, with no
			// API key. The binding is the permission. Search by meaning (step 8) uses
			// it to embed each question and each document an admin adds. AI bindings
			// always run on Cloudflare's network, also under `cf dev`, so local runs
			// use the free allowance too (docs/costs-and-cleanup.md).
			AI: bindings.ai(),
			// Which embedder to use: "workers-ai" (the real model) or "test" (a
			// deterministic stand-in with no network, for unit tests and CI). The
			// tests set it to "test" themselves (vitest.config.ts).
			EMBEDDINGS: bindings.text("workers-ai"),
			// Per-company settings, cached for reads (src/company/settings.ts). Keys
			// start with the company: org:<orgId>:settings. Neon is the source of
			// truth; this only saves a database round trip. Created with
			// `npx cf kv namespaces create --title learn-mcp-step-09-settings`.
			SETTINGS_KV: bindings.kv({ id: "a9b9a971f09a47e4b2bb99ac0d46f301" }),
			// Better Auth's database: users, sessions, companies (organizations),
			// members, OAuth clients, consents and signing keys. Auth data ONLY;
			// business data goes to Neon from this step on.
			// This step has its own database, so testing here can't touch earlier steps'
			// users while it is graded. The id is not a secret: it only works with
			// this account's credentials.
			// Migrations live in ./migrations (cf's default --dir) and are applied
			// with `npx cf d1 migrations apply <database-id> --local`, then without
			// --local for the remote database (cf targets remote by default). Created with
			// `npx cf d1 create --name learn-mcp-step-09-auth`.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-09-auth",
				id: "d4bceb2b-b1b5-4253-8169-9d86a4fcbfdb",
			}),
		},
	},
});
