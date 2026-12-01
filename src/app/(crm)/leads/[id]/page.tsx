import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireMember } from "@/features/auth/session";
import {
  assignLeadAction,
  claimLeadAction,
  deleteLeadAction,
  setStatusAction,
} from "@/features/leads/actions";
import { LeadActions } from "@/features/leads/LeadActions";
import { LeadDetailView } from "@/features/leads/LeadDetail";
import { getLead } from "@/features/leads/queries";

// /leads/[id] (T020): one lead with its whole enquiry history. The member is checked on the server
// and the lead is read through their own session (RLS); an unknown or malformed id is "not found".
// The tab title stays generic so a person's name never lands in browser history.

export const metadata: Metadata = { title: "Lead — CRM" };

export default async function LeadPage({ params }: PageProps<"/leads/[id]">) {
  const { member, supabase } = await requireMember();
  const { id } = await params;
  const lead = await getLead(supabase, id);
  if (!lead) notFound();
  return (
    <LeadDetailView
      lead={lead}
      panel={
        <LeadActions
          lead={{ id: lead.id, status: lead.status, ownerId: lead.ownerId }}
          viewer={{ userId: member.userId, role: member.role }}
          // Only admins assign, so only they get the member list (review: no unneeded data).
          members={member.role === "admin" ? lead.members : []}
          actions={{
            claim: claimLeadAction,
            setStatus: setStatusAction,
            assign: assignLeadAction,
            remove: deleteLeadAction,
          }}
        />
      }
    />
  );
}
