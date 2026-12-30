import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Gives every test file a D1 database with Better Auth's tables, from the
// same migration files the real database gets. Already-applied migrations are
// skipped, so running this before each file is safe.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
