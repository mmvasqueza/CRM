import Link from "next/link";
import type { ReactNode } from "react";
import {
  CHANNEL_LABELS,
  COMPANY_SIZE_LABELS,
  formatWhen,
  LANGUAGE_LABELS,
  ownerLabel,
  SERVICE_LABELS,
  STATUS_LABELS,
  statusPillClass,
} from "./display";
import type { EnquiryView, LeadDetail } from "./queries";

// T020 — the lead detail screen as the owner approved it (T018 sketch): everything the person sent,
// every enquiry newest first with its time and fields, and the consent (AC1, AC6). The actions
// panel (claim, status, assign, delete) joins in T021.

const NOT_GIVEN = "Not given";

// Values typed into a public form end up in links, so links are built only from safe shapes: a
// phone link from its digits, and an email link only when nothing in it could add mail headers
// or a second recipient (? & # % for headers and encoded new lines; , ; for more addresses).
const SAFE_EMAIL = /^[^\s?&#%,;"<>\\]+@[^\s?&#%,;"<>\\]+$/;

function phoneLink(phone: string): ReactNode {
  const digits = phone.replace(/[^\d+]/g, "");
  if (digits === "") return phone;
  return (
    <a href={`tel:${digits}`} className="text-indigo-800 underline">
      {phone}
    </a>
  );
}

function emailLink(email: string): ReactNode {
  if (!SAFE_EMAIL.test(email)) return email;
  return (
    <a href={`mailto:${email}`} className="text-indigo-800 underline">
      {email}
    </a>
  );
}

function labelOf(
  labels: Readonly<Record<string, string>>,
  code: string | null,
): string | null {
  return code === null ? null : (labels[code] ?? code);
}

function Field({
  term,
  children,
  wide = false,
}: {
  readonly term: string;
  readonly children: ReactNode;
  readonly wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-sm font-semibold text-slate-600">{term}</dt>
      <dd className="mt-1 wrap-anywhere text-slate-900">{children}</dd>
    </div>
  );
}

function Contact({ lead }: { readonly lead: LeadDetail }) {
  return (
    <section
      aria-labelledby="contact-heading"
      className="rounded-2xl border border-slate-200 bg-white p-6"
    >
      <h2 id="contact-heading" className="text-lg font-semibold">
        Contact
      </h2>
      <p className="mt-1 mb-4 text-sm text-slate-600">
        As first sent. Later enquiries below may differ.
      </p>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
        <Field term="Email">{emailLink(lead.email)}</Field>
        <Field term="Phone">
          {lead.phone ? phoneLink(lead.phone) : NOT_GIVEN}
        </Field>
        <Field term="Company">{lead.company}</Field>
        <Field term="Company size">
          {labelOf(COMPANY_SIZE_LABELS, lead.companySize) ?? NOT_GIVEN}
        </Field>
        <Field term="Service">
          {labelOf(SERVICE_LABELS, lead.service) ?? NOT_GIVEN}
        </Field>
        <Field term="Language">{labelOf(LANGUAGE_LABELS, lead.language)}</Field>
        <Field term="Consent" wide>
          {`Given ${formatWhen(lead.consentAt)} · wording version ${lead.consentVersion}`}
        </Field>
      </dl>
    </section>
  );
}

function asSent(enquiry: EnquiryView): string {
  return [
    enquiry.name,
    enquiry.company,
    enquiry.phone ?? "phone not given",
    labelOf(COMPANY_SIZE_LABELS, enquiry.companySize),
    labelOf(SERVICE_LABELS, enquiry.service),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

function Enquiry({
  enquiry,
  position,
  count,
}: {
  readonly enquiry: EnquiryView;
  readonly position: number;
  readonly count: number;
}) {
  const when = formatWhen(enquiry.submittedAt);
  return (
    <li className="rounded-xl border border-slate-200 p-5">
      <article aria-label={`Enquiry ${position} of ${count}, ${when}`}>
        <div className="flex flex-wrap justify-between gap-2">
          <h3 className="font-semibold">
            <time dateTime={enquiry.submittedAt}>{when}</time>
          </h3>
          <span className="text-sm text-slate-600">
            {`${labelOf(CHANNEL_LABELS, enquiry.channel)} · ${labelOf(LANGUAGE_LABELS, enquiry.language)}`}
          </span>
        </div>
        <p className="mt-3 leading-relaxed whitespace-pre-line">
          {enquiry.challenge}
        </p>
        <p className="mt-3 text-sm text-slate-600">
          {`As sent: ${asSent(enquiry)} · Consent ${formatWhen(enquiry.consentAt)} (${enquiry.consentVersion})`}
        </p>
      </article>
    </li>
  );
}

export function LeadDetailView({
  lead,
  panel,
}: {
  readonly lead: LeadDetail;
  /** The actions panel (T021), beside the details; it wraps below them on a phone. */
  readonly panel?: ReactNode;
}) {
  return (
    <>
      <Link
        href="/leads"
        className="inline-flex min-h-11 items-center font-semibold text-indigo-800 underline-offset-4 hover:underline"
      >
        ← All leads
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          {lead.name}
        </h1>
        <span className={statusPillClass(lead.status)}>
          {STATUS_LABELS[lead.status]}
        </span>
      </div>
      <p className="mt-1 text-slate-600">
        {`${lead.company} · Owner: ${ownerLabel(lead.ownerId, lead.ownerEmail)} · First received ${formatWhen(lead.receivedAt)}`}
      </p>
      <div className="mt-6 flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_34rem] flex-col gap-6">
          <Contact lead={lead} />
          <section
            aria-labelledby="enquiries-heading"
            className="rounded-2xl border border-slate-200 bg-white p-6"
          >
            <h2 id="enquiries-heading" className="text-lg font-semibold">
              {`Enquiries (${lead.enquiries.length})`}
            </h2>
            <p className="mt-1 mb-4 text-sm text-slate-600">
              Everything the person sent, newest first.
            </p>
            <ol className="flex flex-col gap-4">
              {lead.enquiries.map((enquiry, index) => (
                <Enquiry
                  key={enquiry.id}
                  enquiry={enquiry}
                  position={index + 1}
                  count={lead.enquiries.length}
                />
              ))}
            </ol>
          </section>
        </div>
        {panel && <div className="min-w-0 flex-[1_1_18rem]">{panel}</div>}
      </div>
    </>
  );
}
