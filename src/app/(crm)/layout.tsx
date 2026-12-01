import Link from "next/link";
import type { ReactNode } from "react";
import { signOut } from "@/features/auth/actions";
import { requireMember } from "@/features/auth/session";

// T019 — the frame around every CRM page (approved sketch, T018): brand, main navigation, who is
// signed in and Sign out. It checks the member on the server before anything renders. Members and
// Alerts join the navigation, for admins only, when their pages exist (T022, T023).

export default async function CrmLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { member } = await requireMember();
  const role = member.role === "admin" ? "Admin" : "Sales";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex min-h-16 max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-2">
          <p className="text-xs font-bold tracking-widest text-indigo-700 uppercase">
            Digital System Pros · CRM
          </p>
          <nav aria-label="Main" className="flex flex-wrap gap-1">
            <Link
              href="/leads"
              aria-current="page"
              className="rounded-lg bg-indigo-50 px-3.5 py-2.5 font-semibold text-indigo-900"
            >
              Leads
            </Link>
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <span>{`${member.email} · ${role}`}</span>
            <form action={signOut}>
              <button
                type="submit"
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 font-semibold text-slate-900 hover:bg-slate-50"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 pt-8 pb-12">{children}</main>
    </div>
  );
}
