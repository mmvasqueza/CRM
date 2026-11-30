"use server";

import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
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

export async function signOut(): Promise<never> {
  const supabase = await createServerSupabase();
  // This browser only: signing out on a laptop must not end the session on a phone.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
