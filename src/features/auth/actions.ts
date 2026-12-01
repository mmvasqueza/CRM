"use server";

import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { log } from "@/lib/log";
import { requestSignInLink } from "./login";
import type { SignInState } from "./messages";

// T016 — the sign-in form's action and the sign-out action. Server Actions are public endpoints,
// so each one checks its own input.

export async function requestSignInLinkAction(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  return requestSignInLink(formData.get("email"));
}

/**
 * Pressing "Sign in" on /auth/confirm. The emailed token becomes a session only here, on a POST,
 * so a mail scanner that opens the link cannot use it up. Only an active member keeps the session;
 * anyone else is signed out again and gets the one generic refusal (AC15).
 */
export async function confirmSignIn(formData: FormData): Promise<never> {
  const tokenHash = formData.get("token_hash");
  if (
    typeof tokenHash !== "string" ||
    tokenHash === "" ||
    tokenHash.length > 512
  ) {
    log.info({ outcome: "SIGN_IN_REFUSED" });
    redirect("/login?error=refused");
  }
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: "email",
  });
  if (error) {
    log.info({ outcome: "SIGN_IN_REFUSED" });
    redirect("/login?error=refused");
  }
  // Read as the new session: RLS shows a member their own row only while they are active.
  const { data: user } = await supabase.auth.getUser();
  const { data: member } = await supabase
    .from("members")
    .select("active")
    .eq("user_id", user.user?.id ?? "")
    .maybeSingle();
  if (member?.active !== true) {
    await supabase.auth.signOut({ scope: "local" });
    log.info({ outcome: "SIGN_IN_REFUSED" });
    redirect("/login?error=refused");
  }
  log.info({ outcome: "SIGNED_IN" });
  redirect("/leads");
}

export async function signOut(): Promise<never> {
  const supabase = await createServerSupabase();
  // This browser only: signing out on a laptop must not end the session on a phone.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
