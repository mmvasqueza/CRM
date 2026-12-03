import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { KEEPER_ADMIN_EMAIL, KEEPER_MARKER } from "./auth";
import { assertCleanTestDatabase } from "./clean-database";
import { localSupabase } from "./local-supabase";

// Vitest global setup (review L241). The integration suites keep one permanent "keeper" admin so
// the admins they create can always be removed (the CRM never removes its last active admin,
// AC27). After the last suite the keeper goes too, so the database tests (`supabase test db`),
// which count members and alert recipients, start from an empty members table again.
//
// Removing the last admin is refused by design; only psql inside the LOCAL database container
// may step around the trigger, for this one test fixture. localSupabase() first refuses any
// non-local test address, and `docker exec` can only reach a container on this machine.

const KEEPER = KEEPER_ADMIN_EMAIL.replaceAll("'", "''");

// Ordinary deletes first (its alert jobs, any lead it owns): with triggers off, the foreign keys'
// own cascade and set-null actions do not run either.
const REMOVE_KEEPER = `
begin;
delete from public.alert_jobs
  where recipient_id in (select user_id from public.members where email = '${KEEPER}');
update public.leads set owner_id = null
  where owner_id in (select user_id from public.members where email = '${KEEPER}');
set local session_replication_role = replica;
delete from public.members where email = '${KEEPER}';
set local session_replication_role = origin;
delete from auth.users where email = '${KEEPER}';
commit;
`;

/** The local database container: supabase_db_<project_id> (supabase/config.jsonc). */
function databaseContainer(): string {
  const config = readFileSync("supabase/config.jsonc", "utf8");
  const id = /"project_id"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(config)?.[1];
  if (!id) throw new Error("supabase/config.jsonc has no project_id");
  return `supabase_db_${id}`;
}

/**
 * Before any test: the local database must hold nothing but test fixtures (T031). Without a local
 * stack there is nothing to check — unit tests alone still run, and an integration test then
 * says plainly that Supabase is not running.
 */
export async function setup(): Promise<void> {
  let stack;
  try {
    stack = localSupabase();
  } catch (error) {
    if (error instanceof Error && error.message.includes("not running")) return;
    throw error;
  }
  // Read once here and handed to every test file, as CI does: otherwise each file runs
  // `supabase status` again inside its first hook, which can outlast the hook's time limit on a
  // busy machine (T031 review). Values stay in this run's memory; nothing is printed or written.
  process.env.SUPABASE_TEST_URL ??= stack.url;
  process.env.SUPABASE_TEST_PUBLISHABLE_KEY ??= stack.publishableKey;
  process.env.SUPABASE_TEST_SECRET_KEY ??= stack.secretKey;
  process.env.SUPABASE_TEST_MAILPIT_URL ??= stack.mailpitUrl;
  await assertCleanTestDatabase();
}

export function teardown(): void {
  // Only after a run that used the keeper (review L248): unit tests alone need no database, so a
  // run without a local stack must not fail here. Two runs at once on one database are not
  // supported (they share fixtures); the marker stays until a cleanup succeeds.
  if (!existsSync(KEEPER_MARKER)) return;
  localSupabase();
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      databaseContainer(),
      "psql",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-q",
    ],
    { input: REMOVE_KEEPER, stdio: ["pipe", "ignore", "pipe"] },
  );
  rmSync(KEEPER_MARKER, { force: true });
}
