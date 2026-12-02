"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The CRM's main navigation (T022, T023): Leads for everyone, Members and Alerts for admins. The
// link for the section in use carries aria-current="page", so screen readers say where the person
// is; a lead's own page counts as Leads.

const LINK = "rounded-lg px-3.5 py-2.5 font-semibold";
const CURRENT = `${LINK} bg-indigo-50 text-indigo-900`;
const OTHER = `${LINK} text-slate-700 hover:bg-slate-100`;

export function CrmNav({ isAdmin }: { readonly isAdmin: boolean }) {
  const path = usePathname();
  const links = [
    { href: "/leads", label: "Leads" },
    ...(isAdmin
      ? [
          { href: "/members", label: "Members" },
          { href: "/alerts", label: "Alerts" },
        ]
      : []),
  ];
  return (
    <nav aria-label="Main" className="flex flex-wrap gap-1">
      {links.map(({ href, label }) => {
        const current = path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={current ? CURRENT : OTHER}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
