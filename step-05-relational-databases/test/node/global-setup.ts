/**
 * Vitest globalSetup, in Node: creates and migrates this run's own database
 * before any test, and drops it after the last one (see test-database.ts).
 */
import { migrate } from "../../scripts/migrate.ts";
import { createTestDatabase, dropTestDatabase, testDatabase } from "./test-database.ts";

export async function setup(): Promise<() => Promise<void>> {
  const { name, url, admin } = testDatabase();
  await createTestDatabase(name, admin);
  // The same runner and the same files as every Neon branch, so the tests
  // also prove the migrations run cleanly on an empty database.
  await migrate(url);
  return () => dropTestDatabase(name, admin);
}
