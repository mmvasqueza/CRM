import { teardown } from "../../tests/support/global-setup";

// After the end-to-end run, the shared "keeper" admin the specs needed is removed again, exactly
// as after the unit/integration run, so `supabase test db` starts from an empty members table.
export default function globalTeardown(): void {
  teardown();
}
