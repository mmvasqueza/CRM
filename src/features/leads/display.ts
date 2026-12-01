import type { LeadStatus } from "./queries";

// T019 — how a lead's status and times read on screen (approved sketch, T018). A status is always
// shown as its word inside a tinted pill: the tint helps, the word carries the meaning (P20).

export const STATUS_LABELS: Readonly<Record<LeadStatus, string>> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  disqualified: "Disqualified",
};

// T020 — what the website form stores, as words (the database's check constraints list the codes).
export const COMPANY_SIZE_LABELS: Readonly<Record<string, string>> = {
  micro: "Micro",
  pequena: "Small",
  mediana: "Medium",
  grande: "Large",
};

export const SERVICE_LABELS: Readonly<Record<string, string>> = {
  gestion: "Business management",
  web: "Website",
  apps: "Apps",
  ia: "AI",
  automatizacion: "Automation",
};

export const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  es: "Spanish",
  en: "English",
};

export const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  website: "Website form",
};

/** Who owns a lead, in words: their email, "Former member" if no longer listed, or "Unassigned". */
export function ownerLabel(
  ownerId: string | null,
  ownerEmail: string | null,
): string {
  if (ownerEmail) return ownerEmail;
  return ownerId ? "Former member" : "Unassigned";
}

const PILL =
  "inline-block rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap";

const PILL_TINTS: Readonly<Record<LeadStatus, string>> = {
  new: "bg-indigo-100 text-indigo-900",
  contacted: "bg-amber-100 text-amber-900",
  qualified: "bg-emerald-100 text-emerald-900",
  disqualified: "bg-slate-200 text-slate-700",
};

export function statusPillClass(status: LeadStatus): string {
  return `${PILL} ${PILL_TINTS[status]}`;
}

// The team works in Nicaragua; times are shown there whatever zone the server runs in.
export const CRM_TIME_ZONE = "America/Managua";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  timeZone: CRM_TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "30 Nov 2026, 10:22" in the team's time zone. */
export function formatWhen(iso: string): string {
  return WHEN.format(new Date(iso));
}
