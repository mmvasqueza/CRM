import "server-only";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitSource } from "@/features/leads/intake/handler";
import { readPublicEnv } from "@/lib/env";
import { log } from "@/lib/log";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { readAppUrl } from "./config";
import {
  EMAIL_INVALID,
  LINK_REQUESTED,
  SIGN_IN_UNAVAILABLE,
  type SignInState,
} from "./messages";

// T016 — asking for a sign-in link (AC8, AC9, AC15). Security reviews, decision #24:
// - Every request takes the same path and time, member or not: validate, count it against the
//   SOURCE (IP) limit, schedule the rest with after(), answer the one neutral sentence. Whether
//   the person is a member is only decided after the answer, so nothing reveals who is one.
// - The per-EMAIL limit counts only links actually sent, and is checked after the answer: a
//   stranger hammering a member's address uses up their own source allowance, never the
//   member's, so they cannot lock the member out.
// - The link is a token-hash link to /auth/confirm (supabase/templates/magic-link.html); the
//   token is only used when the person presses "Sign in" there (POST), so mail scanners that
//   open links cannot burn it.

const emailSchema = z.string().trim().max(254).pipe(z.email());

// The salt keeps the keys (sha256 of an email or IP) from being reversed by hashing likely
// values; the same floor as the intake's (T012).
const MIN_SALT_LENGTH = 32;

function readSalt(): string {
  const salt = process.env.RATE_LIMIT_SALT?.trim() ?? "";
  if (salt.length < MIN_SALT_LENGTH) {
    throw new Error("Invalid environment variable(s): RATE_LIMIT_SALT");
  }
  return salt;
}

export function signInKey(
  kind: "ip" | "mail",
  value: string,
  salt: string,
): string {
  return createHash("sha256")
    .update(`sign-in-${kind}:${value}${salt}`)
    .digest("hex");
}

/** One hit on a limit (5 per 10 minutes per key). An error is thrown, never read as allowed. */
async function hit(key: string): Promise<boolean> {
  const { data, error } = await createAdminSupabase().rpc("rate_limit_hit", {
    p_key_hash: key,
  });
  if (error) throw new Error(`rate limit check failed (${error.code})`);
  return data === true;
}

async function isActiveMember(email: string): Promise<boolean> {
  // Service role: the person asking is not signed in, so RLS would show them nothing.
  const { data, error } = await createAdminSupabase()
    .from("members")
    .select("active")
    .eq("email", email)
    .maybeSingle();
  if (error) throw new Error(`members lookup failed (${error.code})`);
  return data?.active === true;
}

/**
 * Emails an existing account its one-time sign-in link (token hash → /auth/confirm, expires after
 * 24 h). Shared by sign-in and member invites (T022), so both use the one scanner-safe link.
 * Never creates an account. Answers whether Supabase accepted the request.
 */
export async function sendSignInLink(email: string): Promise<boolean> {
  const { supabaseUrl, supabasePublishableKey } = readPublicEnv();
  // No session and no PKCE here: the token-hash link carries everything /auth/confirm needs.
  const auth = createClient(supabaseUrl, supabasePublishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: "implicit",
    },
  }).auth;
  const { error } = await auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: `${readAppUrl()}/auth/confirm`,
    },
  });
  return !error;
}

/** Runs after the answer has gone out. Never throws. */
export async function sendLinkIfActiveMember(
  email: string,
  salt: string,
): Promise<void> {
  try {
    if (!(await isActiveMember(email))) {
      log.info({ outcome: "SIGN_IN_LINK_SKIPPED" });
      return;
    }
    if (!(await hit(signInKey("mail", email, salt)))) {
      log.info({ outcome: "SIGN_IN_MAIL_LIMITED" });
      return;
    }
    const sent = await sendSignInLink(email);
    log.info({ outcome: sent ? "SIGN_IN_LINK_SENT" : "SIGN_IN_LINK_FAILED" });
  } catch {
    log.error({ outcome: "SIGN_IN_LINK_FAILED" });
  }
}

export async function requestSignInLink(raw: unknown): Promise<SignInState> {
  const parsed = emailSchema.safeParse(raw);
  if (!parsed.success) return { status: "invalid", message: EMAIL_INVALID };
  const email = parsed.data.toLowerCase();

  try {
    const salt = readSalt();
    const source = rateLimitSource(clientIp(await headers()));
    if (await hit(signInKey("ip", source, salt))) {
      after(() => sendLinkIfActiveMember(email, salt));
    } else {
      log.info({ outcome: "SIGN_IN_RATE_LIMITED" });
    }
  } catch {
    // Misconfiguration or the database being down: said plainly (it reveals nothing about who
    // is a member), never answered as if a link were on its way.
    log.error({ outcome: "SIGN_IN_UNAVAILABLE" });
    return { status: "error", message: SIGN_IN_UNAVAILABLE };
  }
  // The same answer for members, strangers and limited sources: nothing tells them apart.
  return { status: "sent", message: LINK_REQUESTED };
}
