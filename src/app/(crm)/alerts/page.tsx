import type { Metadata } from "next";
import { AlertsPanel } from "@/features/email/alerts/AlertsPanel";
import { listAlertJobs } from "@/features/email/alerts/panel";
import { requireMember } from "@/features/auth/session";

// /alerts (T023): the alert emails that still need attention, for admins only. A sales member
// gets the refusal and no alert data; the database (RLS) also lets only active admins read them.

export const metadata: Metadata = { title: "Alerts — CRM" };

export default async function AlertsPage() {
  const { member, supabase } = await requireMember();
  if (member.role !== "admin") {
    return (
      <section
        role="alert"
        className="rounded-2xl border border-slate-200 bg-white p-8"
      >
        <h1 className="text-xl font-semibold">Only an admin can see alerts.</h1>
      </section>
    );
  }
  return <AlertsPanel {...await listAlertJobs(supabase)} />;
}
