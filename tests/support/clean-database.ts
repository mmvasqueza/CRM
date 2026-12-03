import type { SupabaseClient } from "@supabase/supabase-js";
import { KEEPER_ADMIN_EMAIL } from "./auth";
import { testAdminClient } from "./local-supabase";

// T031 — the integration and e2e suites create and remove members (admins included) in the one
// local database. Anyone else in it — demo data, a crashed run's leftovers — changes what the
// "last admin" rule allows, so results go wrong in confusing ways (owner audit 2026-12-02: 12
// failures from one demo admin). Before any test runs, the setup stops with one plain message.
// The message names email domains only: whole addresses are personal data (P10).

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  // A stored value without "@" is shown as such, never printed whole (security review).
  return at === -1 ? "(no domain)" : email.slice(at + 1);
}

/** Null when only test fixtures could be in the members table; otherwise what to do about it. */
export function cleanDatabaseProblem(emails: readonly string[]): string | null {
  const strangers = emails.filter((email) => email !== KEEPER_ADMIN_EMAIL);
  if (strangers.length === 0) return null;
  const domains = [...new Set(strangers.map(domainOf))].sort();
  const count =
    strangers.length === 1
      ? "1 member that is"
      : `${strangers.length} members that are`;
  return (
    `The local test database already holds ${count} not test data (${domains.join(", ")}). ` +
    "The tests create and remove admins, so other members change their results. " +
    "Empty the local database with `npx supabase db reset`, then run the tests again."
  );
}

/**
 * Throws the message above when the local database is not the tests' alone. Fails closed: a
 * members read that errors or returns nothing stops the run too, never counts as "clean".
 */
export async function assertCleanTestDatabase(
  db: SupabaseClient = testAdminClient(),
): Promise<void> {
  const { data, error } = await db.from("members").select("email");
  if (error || !data) {
    throw new Error(`test setup failed: ${error?.code ?? "no members read"}`);
  }
  const problem = cleanDatabaseProblem(data.map((row) => String(row.email)));
  if (problem) throw new Error(problem);
}
