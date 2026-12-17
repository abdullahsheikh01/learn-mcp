import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testDatabase } from "./test/node/test-database.ts";

// This run's own Postgres database (created, migrated and dropped by
// test/node/global-setup.ts). Worked out here so the Worker under test gets
// its URL as DATABASE_URL, exactly as the deployed Worker gets the real one.
const database = testDatabase();

// Runs the tests inside workerd, the same runtime as production, using the
// Worker described in cloudflare.config.ts.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      // Read the Worker from cloudflare.config.ts.
      config: true,
      miniflare: {
        bindings: {
          // The tests call the Worker at http://localhost, so tokens are
          // issued by and for that address.
          BETTER_AUTH_URL: "http://localhost",
          // A test-only secret, so the tests never need a .dev.vars file.
          BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
          // The test run's own database, never a branch the server uses.
          DATABASE_URL: database.url,
          // Nothing listens on port 1, so a connection is refused at once.
          // test/db-client.test.ts uses it to check a failed connection is a
          // normal error.
          UNREACHABLE_DATABASE_URL: "postgresql://test:test@127.0.0.1:1/no_database",
          // The same migrations `cf d1 migrations apply` runs, applied
          // to the test database by test/apply-migrations.ts.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    globalSetup: ["./test/node/global-setup.ts"],
    // Many tests run a full OAuth sign-in (with password hashing) first. With
    // several files in parallel, that can pass Vitest's 5 s default, which makes
    // tests fail for slowness rather than for a bug.
    testTimeout: 30_000,
  },
});
