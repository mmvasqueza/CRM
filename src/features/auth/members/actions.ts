"use server";

import { revalidatePath } from "next/cache";
import { requireMember } from "@/features/auth/session";
import {
  changeRole,
  inviteMember,
  MEMBER_MESSAGES,
  setActive,
  type MemberResult,
} from "./members";

// T022 — the members admin as form actions (useActionState). Server Actions are public
// endpoints: each one checks the member on the server and reads only its own fields; the admin
// check and the last-admin rule stay in the database (members.ts). /members is redrawn after
// every result, refused ones included, so the page never shows a stale team.

type State = MemberResult | null;

/** A form field as text; anything else (a file, nothing) reads as "". */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

export async function inviteMemberAction(
  _previous: State,
  formData: FormData,
): Promise<MemberResult> {
  const { supabase } = await requireMember();
  const result = await inviteMember(
    supabase,
    field(formData, "email"),
    field(formData, "role"),
  );
  revalidatePath("/members");
  return result;
}

export async function changeRoleAction(
  _previous: State,
  formData: FormData,
): Promise<MemberResult> {
  const { supabase } = await requireMember();
  const result = await changeRole(
    supabase,
    field(formData, "memberId"),
    field(formData, "role"),
  );
  revalidatePath("/members");
  return result;
}

export async function setActiveAction(
  _previous: State,
  formData: FormData,
): Promise<MemberResult> {
  const { supabase } = await requireMember();
  const active = field(formData, "active");
  if (active !== "true" && active !== "false") {
    return {
      success: false,
      data: null,
      error: { code: "INVALID", message: MEMBER_MESSAGES.INVALID },
    };
  }
  const result = await setActive(
    supabase,
    field(formData, "memberId"),
    active === "true",
  );
  revalidatePath("/members");
  return result;
}
