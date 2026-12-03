import { execSync } from "node:child_process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Integration tests run against the real local Supabase (plan §5: Postgres + RLS are never
// mocked). CI exports the values from `supabase status -o env`; locally they are read the same
// way when not already set. Values are never printed.

export interface LocalSupabase {
  readonly url: string;
  readonly publishableKey: string;
  readonly secretKey: string;
  readonly mailpitUrl: string;
}

let cached: LocalSupabase | undefined;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function fromStatus(): Record<string, string> {
  let out: string;
  try {
    out = execSync("npx -y supabase@3.4.0 status -o env", {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    });
  } catch {
    // A stopped stack makes `supabase status` exit non-zero: no values, so the caller says
    // plainly "not running" (the global setup relies on that wording — T031 review).
    return {};
  }
  const values: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const match = /^([A-Z_]+)="?([^"]*)"?$/.exec(line.trim());
    if (match?.[1] && match[2] !== undefined) values[match[1]] = match[2];
  }
  return values;
}

export function localSupabase(): LocalSupabase {
  if (cached) return cached;
  const env = process.env;
  // `supabase status` only when something is missing: a partly preset environment is filled in,
  // never mistaken for a stopped stack (T031 review).
  const status =
    env.SUPABASE_TEST_URL &&
    env.SUPABASE_TEST_PUBLISHABLE_KEY &&
    env.SUPABASE_TEST_SECRET_KEY
      ? {}
      : fromStatus();
  const url = env.SUPABASE_TEST_URL ?? status.API_URL;
  const publishableKey =
    env.SUPABASE_TEST_PUBLISHABLE_KEY ?? status.PUBLISHABLE_KEY;
  const secretKey = env.SUPABASE_TEST_SECRET_KEY ?? status.SECRET_KEY;
  const mailpitUrl =
    env.SUPABASE_TEST_MAILPIT_URL ??
    status.MAILPIT_URL ??
    "http://127.0.0.1:54324";
  if (!url || !publishableKey || !secretKey) {
    throw new Error(
      "Local Supabase is not running: start it with `npx supabase start` (integration tests need it).",
    );
  }
  // The helpers write and delete with the secret key: only ever against a stack on this machine,
  // never a real project, whatever SUPABASE_TEST_* says (review L247).
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(
      "Integration tests run only on this machine: SUPABASE_TEST_URL must point at 127.0.0.1 or localhost.",
    );
  }
  cached = { url, publishableKey, secretKey, mailpitUrl };
  return cached;
}

/** Service-role client for test setup and assertions only. */
export function testAdminClient(): SupabaseClient {
  const { url, secretKey } = localSupabase();
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Points the app's own env-reading clients at the local stack. */
export function appEnvForLocalSupabase(): Record<string, string> {
  const { url, publishableKey, secretKey } = localSupabase();
  return {
    NEXT_PUBLIC_SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEY: secretKey,
  };
}
