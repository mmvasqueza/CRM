import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { log } from "@/lib/log";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sendSignInLink } from "../login";

// T022 — managing the team: invite, change a role, deactivate or reactivate (AC8, AC15, AC27,
// AC28). Every request starts AS the signed-in viewer:
// - role and active changes go through the T008 database functions (admin check and the
//   last-admin rule live there); only after they succeed does the secret key ban or unban the
//   account at Supabase Auth, so a deactivated member cannot sign in at all;
// - an invite first asks the database whether the viewer is an active admin; only then does the
//   secret key create the account and the member row. The person gets the same one-time sign-in
//   link as everyone else (token hash → /auth/confirm, 24 h; one reviewed link path, T016).
// Input is checked before anything else, and every refusal comes back in the plan's words.

export const MEMBER_MESSAGES = {
  FORBIDDEN: "Only an admin can manage members.",
  ALREADY_MEMBER: "This person is already a member.",
  INVALID: "Enter a valid email and role.",
  LAST_ADMIN: "The CRM needs at least one active admin.",
  NOT_FOUND: "That member no longer exists.",
  UNAVAILABLE: "That did not work. Please try again in a moment.",
} as const;

export type MemberCode = keyof typeof MEMBER_MESSAGES;

export type MemberResult =
  | {
      readonly success: true;
      readonly data: { readonly message: string };
      readonly error: null;
    }
  | {
      readonly success: false;
      readonly data: null;
      readonly error: { readonly code: MemberCode; readonly message: string };
    };

export const MEMBER_ROLES = ["admin", "sales"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
const ROLE_LABELS: Readonly<Record<MemberRole, string>> = {
  admin: "Admin",
  sales: "Sales",
};

// The codes the member functions and the last-admin trigger raise (SQLSTATE P0001).
const DATABASE_CODES = new Set<MemberCode>([
  "FORBIDDEN",
  "INVALID",
  "NOT_FOUND",
  "LAST_ADMIN",
]);

// Deactivation bans the account at Supabase Auth for about 100 years; reactivation lifts it.
const BAN_DURATION = "876000h";

const UNIQUE_VIOLATION = "23505";

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
const isUuid = (value: string): boolean => z.uuid().safeParse(value).success;
const roleOf = (value: unknown): MemberRole | undefined =>
  MEMBER_ROLES.find((role) => role === value);

function done(message: string): MemberResult {
  return { success: true, data: { message }, error: null };
}

function refused(code: MemberCode): MemberResult {
  return {
    success: false,
    data: null,
    error: { code, message: MEMBER_MESSAGES[code] },
  };
}

/** Logs only a SQLSTATE-shaped code, never a message (it could quote an email). */
function failed(outcome: string, error: unknown): MemberResult {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : undefined;
  log.error({ outcome, ...(code ? { code } : {}) });
  return refused("UNAVAILABLE");
}

async function isActiveAdmin(viewer: SupabaseClient): Promise<boolean> {
  const { data, error } = await viewer.rpc("is_active_admin");
  if (error) throw error;
  return data === true;
}

/** The account for this email: created confirmed and without a password, or the existing one. */
async function accountFor(email: string): Promise<string> {
  const admin = createAdminSupabase();
  const created = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (created.data.user) return created.data.user.id;
  if (created.error?.code !== "email_exists") throw created.error;
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({
      page,
      perPage: 200,
    });
    if (error) throw error;
    const user = data.users.find((candidate) => candidate.email === email);
    if (user) return user.id;
    if (data.users.length < 200) break;
  }
  throw new Error("account not found");
}

export async function inviteMember(
  viewer: SupabaseClient,
  rawEmail: unknown,
  rawRole: unknown,
): Promise<MemberResult> {
  const parsed = emailSchema.safeParse(rawEmail);
  const role = roleOf(rawRole);
  if (!parsed.success || !role) return refused("INVALID");
  const email = parsed.data;
  try {
    if (!(await isActiveAdmin(viewer))) return refused("FORBIDDEN");
    const admin = createAdminSupabase();
    const existing = await admin
      .from("members")
      .select("user_id, active, role")
      .eq("email", email)
      .maybeSingle();
    if (existing.error) throw existing.error;
    const now = new Date().toISOString();
    if (existing.data) {
      const { data, error } = await admin.auth.admin.getUserById(
        existing.data.user_id as string,
      );
      if (error) throw error;
      // Someone who has signed in, or a deactivated member, is not re-invited.
      if (data.user?.last_sign_in_at || existing.data.active !== true) {
        return refused("ALREADY_MEMBER");
      }
      const update = await admin
        .from("members")
        .update({ invited_at: now })
        .eq("user_id", existing.data.user_id as string);
      if (update.error) throw update.error;
    } else {
      const userId = await accountFor(email);
      const insert = await admin.from("members").insert({
        user_id: userId,
        email,
        role,
        active: true,
        invited_at: now,
      });
      // A simultaneous invite wrote the member first (unique email): answered as already a member.
      if (insert.error?.code === UNIQUE_VIOLATION)
        return refused("ALREADY_MEMBER");
      if (insert.error) throw insert.error;
    }
    if (!(await sendSignInLink(email))) throw new Error("link not sent");
    log.info({
      outcome: existing.data ? "MEMBER_REINVITED" : "MEMBER_INVITED",
    });
    if (!existing.data) return done(`Invitation sent to ${email}.`);
    // A re-invite never changes the role (that is the list's role control): it says so.
    const kept = roleOf(existing.data.role);
    return done(
      kept && kept !== role
        ? `Invitation sent again to ${email}. Their role stays ${ROLE_LABELS[kept]}; change it in the list.`
        : `Invitation sent again to ${email}.`,
    );
  } catch (error) {
    return failed("MEMBER_INVITE_FAILED", error);
  }
}

/** Runs one member function as the viewer; its refusal in words, or null when it worked. */
async function run(
  viewer: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<MemberResult | null> {
  const { error } = await viewer.rpc(fn, args);
  if (!error) return null;
  const code = error.code === "P0001" ? error.message : "";
  if (DATABASE_CODES.has(code as MemberCode))
    return refused(code as MemberCode);
  return failed("MEMBER_ACTION_FAILED", error);
}

export async function changeRole(
  viewer: SupabaseClient,
  memberId: string,
  rawRole: unknown,
): Promise<MemberResult> {
  const role = roleOf(rawRole);
  if (!isUuid(memberId) || !role) return refused("INVALID");
  const failure = await run(viewer, "set_member_role", {
    p_member: memberId,
    p_role: role,
  });
  if (failure) return failure;
  log.info({ outcome: "MEMBER_ROLE_CHANGED" });
  return done(`Role changed to ${ROLE_LABELS[role]}.`);
}

export async function setActive(
  viewer: SupabaseClient,
  memberId: string,
  active: boolean,
): Promise<MemberResult> {
  if (!isUuid(memberId)) return refused("INVALID");
  const failure = await run(viewer, "set_member_active", {
    p_member: memberId,
    p_active: active,
  });
  if (failure) return failure;
  // The database has checked the viewer is an admin and kept an active admin; now the account.
  const { error } = await createAdminSupabase().auth.admin.updateUserById(
    memberId,
    { ban_duration: active ? "none" : BAN_DURATION },
  );
  if (error) {
    log.error({ outcome: "MEMBER_BAN_FAILED" });
    if (active) {
      // Unblocking failed: put the member back as deactivated, so the page offers Reactivate again
      // and the database never says "active" for an account that cannot sign in (review L265).
      const undo = await viewer.rpc("set_member_active", {
        p_member: memberId,
        p_active: false,
      });
      if (undo.error) log.error({ outcome: "MEMBER_UNDO_FAILED" });
      return refused("UNAVAILABLE");
    }
    // Blocking failed: the deactivation stands. The CRM already refuses a deactivated member
    // everywhere (proxy, every page, RLS, sign-in links); the ban is a second lock (review L265).
  }
  log.info({ outcome: active ? "MEMBER_REACTIVATED" : "MEMBER_DEACTIVATED" });
  return done(
    active
      ? "Member reactivated."
      : "Member deactivated. They can no longer sign in.",
  );
}

export interface TeamMember {
  readonly id: string;
  readonly email: string;
  readonly role: MemberRole;
  /** invited: active but has never signed in; deactivated: can no longer sign in. */
  readonly status: "active" | "invited" | "deactivated";
}

const teamRow = z.object({
  user_id: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  active: z.boolean(),
});

/** Ids of the accounts that have ever signed in (secret key: call it for admins only). */
async function signedInIds(): Promise<ReadonlySet<string>> {
  const admin = createAdminSupabase();
  const ids = new Set<string>();
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({
      page,
      perPage: 200,
    });
    if (error) throw error;
    for (const user of data.users) {
      if (user.last_sign_in_at) ids.add(user.id);
    }
    if (data.users.length < 200) break;
  }
  return ids;
}

/** The whole team for the members page; refuses anyone but an active admin, before the secret key. */
export async function listTeam(
  viewer: SupabaseClient,
): Promise<readonly TeamMember[]> {
  if (!(await isActiveAdmin(viewer))) throw new Error("FORBIDDEN");
  const { data, error } = await viewer
    .from("members")
    .select("user_id, email, role, active")
    .order("email");
  if (error) throw new Error(`members lookup failed (${error.code})`);
  const signedIn = await signedInIds();
  return z
    .array(teamRow)
    .parse(data ?? [])
    .map((row) => ({
      id: row.user_id,
      email: row.email,
      role: row.role,
      status: !row.active
        ? "deactivated"
        : signedIn.has(row.user_id)
          ? "active"
          : "invited",
    }));
}
