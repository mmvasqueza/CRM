import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";

// T019 — who is asking, checked on the server by every CRM page and action (defence in depth:
// the T017 proxy is a convenience, RLS is the boundary, and Next.js advises checking close to the
// data too). Only an active member gets through; the answer is cached for one request.

export interface CurrentMember {
  readonly userId: string;
  readonly email: string;
  readonly role: "admin" | "sales";
}

const memberRow = z.object({
  email: z.string(),
  role: z.enum(["admin", "sales"]),
  active: z.boolean(),
});

export const requireMember = cache(
  async (): Promise<{ member: CurrentMember; supabase: SupabaseClient }> => {
    const supabase = await createServerSupabase();
    const { data } = await supabase.auth.getUser();
    if (!data.user) redirect("/login");

    // Read as the person: RLS shows a member their own row only while they are active.
    const { data: row, error } = await supabase
      .from("members")
      .select("email, role, active")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if (error) throw new Error(`member lookup failed (${error.code})`);
    const parsed = memberRow.safeParse(row);
    if (!parsed.success || !parsed.data.active) {
      redirect("/login?error=refused");
    }
    return {
      member: {
        userId: data.user.id,
        email: parsed.data.email,
        role: parsed.data.role,
      },
      supabase,
    };
  },
);
