import { assertCleanTestDatabase } from "../../tests/support/clean-database";

// Before the end-to-end run, exactly as before the unit/integration run (T031): the local
// database must hold nothing but test fixtures, or the run stops with one plain message.
export default async function globalSetup(): Promise<void> {
  await assertCleanTestDatabase();
}
