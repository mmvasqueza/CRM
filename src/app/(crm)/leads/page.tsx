import type { Metadata } from "next";
import { requireMember } from "@/features/auth/session";
import { LeadList } from "@/features/leads/LeadList";
import { listLeads, parseListParams } from "@/features/leads/queries";

// /leads (T019): the lead list. The member is checked on the server, the address's query is
// checked by parseListParams, and every row comes back through the member's own session (RLS).

export const metadata: Metadata = { title: "Leads — CRM" };

export default async function LeadsPage({ searchParams }: PageProps<"/leads">) {
  const { member, supabase } = await requireMember();
  const params = parseListParams(await searchParams);
  const result = await listLeads(supabase, params, member.userId);
  return <LeadList result={result} params={params} />;
}
