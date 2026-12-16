import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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
          // The same migrations `cf d1 migrations apply` runs, applied
          // to the test database by test/apply-migrations.ts.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Many tests run a full OAuth sign-in (with password hashing) first. With
    // five files in parallel, that can pass Vitest's 5 s default, which makes
    // tests fail for slowness rather than for a bug.
    testTimeout: 30_000,
  },
});
