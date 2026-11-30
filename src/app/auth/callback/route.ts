import { readAppUrl } from "@/features/auth/config";
import { log } from "@/lib/log";
import { createServerSupabase } from "@/lib/supabase/server";

// GET /auth/callback — where the emailed sign-in link lands (T016). The code becomes a session
// cookie only for an active member; anyone else is signed out again and sent back to /login with
// the one generic refusal (AC15). Redirects never leave this app (APP_URL from the settings).

function to(path: string): Response {
  return Response.redirect(new URL(path, `${readAppUrl()}/`), 307);
}

export async function GET(request: Request): Promise<Response> {
  const code = new URL(request.url).searchParams.get("code");
  if (!code) {
    log.info({ outcome: "SIGN_IN_REFUSED" });
    return to("/login?error=refused");
  }

  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    log.info({ outcome: "SIGN_IN_REFUSED" });
    return to("/login?error=refused");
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
    return to("/login?error=refused");
  }

  log.info({ outcome: "SIGNED_IN" });
  return to("/leads");
}
