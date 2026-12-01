import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { localSupabase, testAdminClient } from "./local-supabase";

// Signed-in test members against the real local Supabase (plan §5: RLS is never mocked). Each
// suite passes its own email domain, so its cleanup removes only its own people.

export type MemberKind = "admin" | "sales" | "inactive" | "none";

export interface TestUser {
  readonly userId: string;
  readonly email: string;
}

export type CookieJar = Map<string, string>;

// The CRM never lets its last active admin be removed (AC27). This one stays in the test database
// for good, so the admins a suite creates are never the last and can always be cleaned up.
export const KEEPER_ADMIN_EMAIL = "keeper@crm-tests.example.com";

/** Present once a run has used the keeper: the global teardown removes the keeper only then. */
export const KEEPER_MARKER = join(
  process.cwd(),
  "node_modules",
  ".cache",
  "crm-tests",
  "keeper-in-use",
);

async function ensureKeeperAdmin(): Promise<void> {
  // Written before the keeper exists, so even a half-finished setup is cleaned up afterwards.
  mkdirSync(dirname(KEEPER_MARKER), { recursive: true });
  writeFileSync(KEEPER_MARKER, "");
  const db = testAdminClient();
  const { data, error } = await db
    .from("members")
    .select("user_id")
    .eq("email", KEEPER_ADMIN_EMAIL)
    .maybeSingle();
  if (error) throw new Error(`test setup failed: ${error.code}`);
  if (data) return;
  const created = await db.auth.admin.createUser({
    email: KEEPER_ADMIN_EMAIL,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error("test setup failed: could not create the keeper admin");
  }
  const insert = await db.from("members").insert({
    user_id: created.data.user.id,
    email: KEEPER_ADMIN_EMAIL,
    role: "admin",
    active: true,
  });
  if (insert.error) throw new Error(`test setup failed: ${insert.error.code}`);
}

export async function createTestUser(
  domain: string,
  kind: MemberKind,
): Promise<TestUser> {
  if (kind === "admin") await ensureKeeperAdmin();
  const db = testAdminClient();
  const email = `user-${randomUUID()}@${domain}`;
  const created = await db.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error("test setup failed: could not create the user");
  }
  const userId = created.data.user.id;
  if (kind !== "none") {
    const { error } = await db.from("members").insert({
      user_id: userId,
      email,
      role: kind === "admin" ? "admin" : "sales",
      active: kind !== "inactive",
    });
    if (error) throw new Error(`test setup failed: ${error.code}`);
  }
  return { userId, email };
}

/**
 * Removes every lead, member and auth user whose email ends in @domain. Fails loudly when
 * something is left behind: the CRM refuses to remove its last active admin (AC27), so a suite
 * that creates an admin on an otherwise empty database would leak it silently.
 */
export async function removeTestData(domain: string): Promise<void> {
  const db = testAdminClient();
  const leads = await db
    .from("leads")
    .delete()
    .like("email_normalized", `%@${domain}`);
  if (leads.error) throw new Error(`test cleanup failed: ${leads.error.code}`);
  const members = await db
    .from("members")
    .delete()
    .like("email", `%@${domain}`);
  if (members.error) {
    throw new Error(`test cleanup failed: ${members.error.code}`);
  }
  const users = await db.auth.admin.listUsers({ perPage: 1000 });
  for (const user of users.data.users) {
    if (user.email?.endsWith(`@${domain}`)) {
      const { error } = await db.auth.admin.deleteUser(user.id);
      if (error) throw new Error(`test cleanup failed: ${error.message}`);
    }
  }
}

async function hashedToken(email: string): Promise<string> {
  const link = await testAdminClient().auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (link.error) throw new Error("test setup failed: no sign-in link");
  return link.data.properties.hashed_token;
}

/** A Supabase client acting as this person (publishable key + their session), so RLS applies. */
export async function signedInClient(email: string): Promise<SupabaseClient> {
  const { url, publishableKey } = localSupabase();
  const client = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.verifyOtp({
    token_hash: await hashedToken(email),
    type: "email",
  });
  if (error) throw new Error("test setup failed: no session");
  return client;
}

/** A browser's session cookies after a real sign-in (the token-hash exchange /auth/confirm uses). */
export async function signedInCookies(email: string): Promise<CookieJar> {
  const jar: CookieJar = new Map();
  const { url, publishableKey } = localSupabase();
  const browser = createServerClient(url, publishableKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => {
        for (const { name, value } of list) {
          if (value === "") jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const { error } = await browser.auth.verifyOtp({
    token_hash: await hashedToken(email),
    type: "email",
  });
  if (error || jar.size === 0) throw new Error("test setup failed: no session");
  return jar;
}
