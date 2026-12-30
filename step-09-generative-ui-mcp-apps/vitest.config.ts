import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testDatabase } from "./test/node/test-database.ts";

// This run's own Postgres database (created, migrated and dropped by
// test/node/global-setup.ts). Worked out here so the Worker under test gets
// its URL as DATABASE_URL, exactly as the deployed Worker gets the real one.
const database = testDatabase();
// The Worker reaches the database through its HYPERDRIVE binding, whose local
// connection string cloudflare.config.ts reads from this variable. Here it is
// the run's limited connector role, never the owner.
process.env.HYPERDRIVE_LOCAL_URL = database.connectorUrl;
// The dedicated (enterprise) database, a second one on the same test server.
process.env.HYPERDRIVE_DEDICATED_1_LOCAL_URL = database.dedicated.connectorUrl;

// Runs the tests inside workerd, the same runtime as production, using the
// Worker described in cloudflare.config.ts.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      // Read the Worker from cloudflare.config.ts.
      config: true,
      // The AI binding can only run on Cloudflare's network. Without this, the
      // test run would need a Cloudflare login. The tests use the stand-in
      // embedder instead (EMBEDDINGS=test below), so nothing needs the network.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // The tests call the Worker at http://localhost, so tokens are
          // issued by and for that address.
          BETTER_AUTH_URL: "http://localhost",
          // A test-only secret, so the tests never need a .dev.vars file.
          // The deterministic embedder: tests and CI need no network or Workers AI.
          EMBEDDINGS: "test",
          BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
          // The test run's own database, as its OWNER, for the tests' setup
          // (seeding) and for planting bugs. The Worker never gets this: it
          // connects through HYPERDRIVE as the limited connector role.
          OWNER_DATABASE_URL: database.url,
          OWNER_DATABASE_URL_DEDICATED: database.dedicated.url,
          // The name of the limited login role the Worker's HYPERDRIVE connects as.
          TEST_CONNECTOR_ROLE: database.role,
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
    // tests fail for slowness rather than for a bug. Each test also makes several
    // round trips to Neon from a laptop, so the limit is a generous 60 s.
    testTimeout: 60_000,
  },
});
