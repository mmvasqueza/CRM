import type { Metadata } from "next";
import {
  changeRoleAction,
  inviteMemberAction,
  setActiveAction,
} from "@/features/auth/members/actions";
import { MembersAdmin } from "@/features/auth/members/MembersAdmin";
import { listTeam, MEMBER_MESSAGES } from "@/features/auth/members/members";
import { requireMember } from "@/features/auth/session";

// /members (T022): the team, for admins only. A sales member gets the plan's refusal and no
// member data; the team is read (with sign-in status from the secret key) only after the admin
// check. Every action is also refused by the database for anyone but an active admin.

export const metadata: Metadata = { title: "Members — CRM" };

export default async function MembersPage() {
  const { member, supabase } = await requireMember();
  if (member.role !== "admin") {
    return (
      <section
        role="alert"
        className="rounded-2xl border border-slate-200 bg-white p-8"
      >
        <h1 className="text-xl font-semibold">{MEMBER_MESSAGES.FORBIDDEN}</h1>
      </section>
    );
  }
  const team = await listTeam(supabase);
  return (
    <MembersAdmin
      team={team}
      viewerId={member.userId}
      actions={{
        invite: inviteMemberAction,
        changeRole: changeRoleAction,
        setActive: setActiveAction,
      }}
    />
  );
}
