import type { D1Migration } from "cloudflare:test";

// Bindings that exist only in the tests (set in vitest.config.ts). The `env`
// from "cloudflare:workers" is typed by Cloudflare.Env.
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      UNREACHABLE_DATABASE_URL: string;
      OWNER_DATABASE_URL: string;
      OWNER_DATABASE_URL_DEDICATED: string;
      TEST_CONNECTOR_ROLE: string;
    }
  }
}

