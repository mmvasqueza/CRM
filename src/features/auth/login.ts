import "server-only";
import { z } from "zod";
import { log } from "@/lib/log";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { readAppUrl } from "./config";
import { EMAIL_INVALID, LINK_REQUESTED, type SignInState } from "./messages";

// T016 — asking for a sign-in link (AC8, AC9, AC15). A link is sent only to an invited, active
// member: unknown emails and deactivated members get the very same answer and no email, and no
// account is ever created (public sign-up is off, and shouldCreateUser is false besides).

const emailSchema = z.string().trim().max(254).pipe(z.email());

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

export async function requestSignInLink(raw: unknown): Promise<SignInState> {
  const parsed = emailSchema.safeParse(raw);
  if (!parsed.success) return { status: "invalid", message: EMAIL_INVALID };
  const email = parsed.data.toLowerCase();

  try {
    if (await isActiveMember(email)) {
      const supabase = await createServerSupabase();
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: `${readAppUrl()}/auth/callback`,
        },
      });
      log.info({
        outcome: error ? "SIGN_IN_LINK_FAILED" : "SIGN_IN_LINK_SENT",
      });
    } else {
      log.info({ outcome: "SIGN_IN_LINK_SKIPPED" });
    }
  } catch {
    log.error({ outcome: "SIGN_IN_LINK_FAILED" });
  }
  // The same answer in every case: the page never tells who is a member.
  return { status: "sent", message: LINK_REQUESTED };
}
