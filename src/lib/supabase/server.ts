import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { readPublicEnv } from "@/lib/env";

// Supabase client for Server Components, Server Actions and Route Handlers. It acts AS the
// signed-in user (publishable key + session cookies), so row-level security applies.
export async function createServerSupabase() {
  // Cookies first: reading them is what tells Next.js the page needs a request, so `next build`
  // never tries to pre-render a signed-in page (where the settings check would fail the build).
  const cookieStore = await cookies();
  const { supabaseUrl, supabasePublishableKey } = readPublicEnv();

  return createServerClient(supabaseUrl, supabasePublishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components cannot write cookies. The session refresh is written by the
          // proxy (T017) on the same request instead, so skipping it here loses nothing.
        }
      },
    },
  });
}
