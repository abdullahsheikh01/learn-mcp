import { bindings, defineConfig } from "cf/config";
// Imported (not named as a string) so the generated types know the Worker's
// exports, which the tests call as exports.default.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's configuration, read by the Cloudflare CLI (`cf dev`, `cf deploy`),
// Cloudflare's Vite plugin and the Vitest plugin. Converted from step 04's
// wrangler.jsonc with `cf migrate`.
export default defineConfig({
	worker: {
		// Each step deploys as its own Worker so earlier steps stay live for grading.
		name: "learn-mcp-step-05",
		// The day this step was created, in UTC. No "nodejs_compat" flag: Node.js
		// compatibility is on by default for compatibility dates from 2026-08-04.
		compatibilityDate: "2026-12-16",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// This server's own address. Tokens are issued by it and for it, so it
			// must be exactly the URL clients connect to, with no trailing slash.
			// `npm run dev` overrides it with BETTER_AUTH_URL=http://localhost:8787
			// in .dev.vars (see .dev.vars.example), and the tests set their own.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.abdullah6601.workers.dev"),
			// Comma-separated redirect URIs an AI app may use after sign-in
			// (src/auth/redirect-uris.ts): Claude's callback and ChatGPT's stable
			// one (ChatGPT uses it because Better Auth returns RFC 9207's `iss`).
			ALLOWED_REDIRECT_URIS: bindings.text("https://claude.ai/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect"),
			// A secret, never a text value: `.dev.vars` locally, and
			// `npx cf workers secrets update BETTER_AUTH_SECRET` (run by you, in
			// your own terminal) for the deployed Worker.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon connection string for this step's business data. A secret:
			// it holds a password. `.dev.vars` points at the dev branch for local
			// runs; the deployed Worker points at the step-05 branch, set by you in
			// your own terminal with `npx cf workers secrets update DATABASE_URL`.
			// Temporary: step 6 moves the Worker to Hyperdrive and deletes it.
			DATABASE_URL: bindings.secret(),
			// Better Auth's database: users, sessions, companies (organizations),
			// members, OAuth clients, consents and signing keys. Auth data ONLY;
			// business data goes to Neon from this step on.
			// Step 05 has its own database, so testing here can't touch step 04's
			// users while it is graded. The id is not a secret: it only works with
			// this account's credentials.
			// Migrations live in ./migrations (cf's default --dir) and are applied
			// with `npx cf d1 migrations apply <database-id> --local`, then without
			// --local for the remote database (cf targets remote by default). Created with
			// `npx cf d1 create --name learn-mcp-step-05-auth`.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-05-auth",
				id: "67fa44ef-3dd7-47a3-b5bf-0285abd543b3",
			}),
			// The step 02-04 notes, kept only until this step replaces them with
			// Neon sales data. No id on purpose: dev and tests use a local copy, and
			// nothing points at step 04's live notes.
			NOTES: bindings.kv(),
		},
	},
});
