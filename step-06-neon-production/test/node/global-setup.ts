/**
 * Vitest globalSetup, in Node: creates and migrates this run's own database
 * before any test, and drops it after the last one (see test-database.ts).
 */
import { migrate } from "../../scripts/migrate.ts";
import { createTestConnector, createTestDatabase, dropTestConnector, dropTestDatabase, testDatabase } from "./test-database.ts";

export async function setup(): Promise<() => Promise<void>> {
  const { name, url, admin, role } = testDatabase();
  await createTestDatabase(name, admin);
  // The same runner and the same files as every Neon branch, so the tests
  // also prove the migrations run cleanly on an empty database.
  await migrate(url);
  await createTestConnector(role, process.env.TEST_CONNECTOR_PASSWORD!, admin);
  return async () => {
    await dropTestDatabase(name, admin);
    await dropTestConnector(role, admin);
  };
}
