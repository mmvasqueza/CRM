import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { readPublicEnv } from "@/lib/env";
import { log } from "@/lib/log";

// T017 — the guard in front of the CRM pages (AC7). A request to /leads*, /members* or /alerts*
// goes through only with a live session of an ACTIVE member; everyone else is sent to /login and
// the redirect has an empty body, so no lead data can leak. It is a convenience, not the security
// boundary (plan §2): RLS still decides what each query returns. Still, it fails closed.
// - The session is checked with the auth server (getUser), not just read from the cookie, so a
//   session ended elsewhere or a banned user is refused at once.
// - Membership is checked too (T016 review): RLS shows a member their own row only while active.
//   A deactivated member, or a signed-in non-member, is signed out and gets the generic refusal.
// - The redirect never carries the address's query (it may hold a search for a person) and is
//   never cached. A refreshed session is written back on whatever response goes out.

// Supabase's session cookies: sb-<project>-auth-token, split into .0, .1… when large.
const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

export async function proxy(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  try {
    const { supabaseUrl, supabasePublishableKey } = readPublicEnv();
    const supabase = createServerClient(supabaseUrl, supabasePublishableKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, headers) => {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
          for (const [key, value] of Object.entries(headers)) {
            response.headers.set(key, value);
          }
        },
      },
    });

    const { data } = await supabase.auth.getUser();
    if (!data.user) return toLogin(request, response);

    const { data: member, error } = await supabase
      .from("members")
      .select("active")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (error) {
      // The database is down, not the person refused: keep their session, let them retry.
      log.error({ outcome: "PROXY_UNAVAILABLE", code: error.code });
      return toLogin(request, response);
    }
    if (member?.active !== true) {
      // Ends the session on the server too. Best effort: the cookies are cleared below either way.
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      log.info({ outcome: "PROXY_REFUSED" });
      return toLogin(request, response, { refused: true });
    }
    return response;
  } catch {
    log.error({ outcome: "PROXY_UNAVAILABLE" });
    return toLogin(request, response);
  }
}

function toLogin(
  request: NextRequest,
  from: NextResponse,
  { refused = false }: { readonly refused?: boolean } = {},
): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = refused ? "?error=refused" : "";
  const redirect = NextResponse.redirect(url);
  for (const cookie of from.cookies.getAll()) redirect.cookies.set(cookie);
  if (refused) {
    // Cleared here too: if the sign-out call itself fails, the browser still drops the session.
    for (const { name } of request.cookies.getAll()) {
      if (AUTH_COOKIE.test(name)) {
        redirect.cookies.set(name, "", { path: "/", maxAge: 0 });
      }
    }
  }
  redirect.headers.set("Cache-Control", "private, no-store");
  return redirect;
}

export const config = {
  matcher: ["/leads/:path*", "/members/:path*", "/alerts/:path*"],
};
