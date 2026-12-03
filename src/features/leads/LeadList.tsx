import Link from "next/link";
import {
  formatWhen,
  ownerLabel,
  STATUS_LABELS,
  statusPillClass,
} from "./display";
import {
  LEAD_STATUSES,
  LEADS_PAGE_SIZE,
  type LeadPage,
  type LeadRow,
  type ListParams,
  type MemberOption,
} from "./queries";

// T019 — the lead list as the owner approved it (T018 sketch): one search box, status and owner
// filters, newest first, 25 a page with links to newer/older pages, and an empty state (AC12, AC16,
// AC19, AC20). The search form is a plain GET form, so it works without JavaScript and every
// result has an address that can be shared and reloaded.

interface LeadListProps {
  readonly result: LeadPage;
  readonly params: ListParams;
}

const FIELD =
  "min-h-11 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 text-base text-slate-900";
const LABEL = "text-sm font-semibold text-slate-700";

/** The list's address for a page, keeping the search and filters (page 1 is left out). */
function listHref(params: ListParams, page: number): string {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.status) query.set("status", params.status);
  if (params.owner) query.set("owner", params.owner);
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `/leads?${text}` : "/leads";
}

function SearchForm({
  params,
  members,
}: {
  readonly params: ListParams;
  readonly members: readonly MemberOption[];
}) {
  return (
    <form
      role="search"
      aria-label="Find leads"
      action="/leads"
      className="mt-6 flex flex-wrap items-end gap-4 rounded-2xl border border-slate-200 bg-white p-5"
    >
      <div className="flex min-w-64 flex-[3_1_16rem] flex-col gap-1.5">
        <label htmlFor="q" className={LABEL}>
          Search name, email or company
        </label>
        <input
          id="q"
          name="q"
          type="search"
          maxLength={100}
          defaultValue={params.q ?? ""}
          className={FIELD}
        />
      </div>
      <div className="flex min-w-0 flex-[1_1_10rem] flex-col gap-1.5">
        <label htmlFor="status" className={LABEL}>
          Status
        </label>
        <select
          id="status"
          name="status"
          defaultValue={params.status ?? ""}
          className={FIELD}
        >
          <option value="">Any status</option>
          {LEAD_STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABELS[status]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-1.5">
        <label htmlFor="owner" className={LABEL}>
          Owner
        </label>
        <select
          id="owner"
          name="owner"
          defaultValue={params.owner ?? ""}
          className={FIELD}
        >
          <option value="">Anyone</option>
          <option value="unassigned">Unassigned</option>
          <option value="me">Me</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.active ? member.email : `${member.email} (deactivated)`}
            </option>
          ))}
        </select>
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          className="min-h-11 rounded-lg bg-indigo-700 px-5 font-semibold text-white hover:bg-indigo-800"
        >
          Search
        </button>
        <Link
          href="/leads"
          className="inline-flex min-h-11 items-center rounded-lg px-4 font-semibold text-indigo-800 underline-offset-4 hover:underline"
        >
          Clear
        </Link>
      </div>
    </form>
  );
}

function LeadTableRow({ lead }: { readonly lead: LeadRow }) {
  return (
    <tr className="border-t border-slate-200">
      <td className="px-5 py-3.5">
        <Link
          href={`/leads/${lead.id}`}
          className="font-semibold text-indigo-800 underline-offset-4 hover:underline"
        >
          {lead.name}
        </Link>
        {lead.enquiries > 1 && (
          <span className="mt-0.5 block text-sm text-slate-600">
            {lead.enquiries} enquiries
          </span>
        )}
      </td>
      <td className="px-4 py-3.5 text-slate-700">{lead.company}</td>
      <td className="px-4 py-3.5 text-slate-700">{lead.email}</td>
      <td className="px-4 py-3.5 whitespace-nowrap text-slate-700">
        <time dateTime={lead.receivedAt}>{formatWhen(lead.receivedAt)}</time>
      </td>
      <td className="px-4 py-3.5">
        <span className={statusPillClass(lead.status)}>
          {STATUS_LABELS[lead.status]}
        </span>
      </td>
      <td className="px-5 py-3.5">
        {lead.ownerEmail ?? (
          <span className="text-slate-600 italic">
            {ownerLabel(lead.ownerId, null)}
          </span>
        )}
      </td>
    </tr>
  );
}

function LeadTable({ result }: Pick<LeadListProps, "result">) {
  const first = (result.page - 1) * LEADS_PAGE_SIZE + 1;
  const last = first + result.rows.length - 1;
  const heads = ["Name", "Company", "Email", "Received", "Status", "Owner"];
  return (
    <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      <table className="w-full min-w-[54rem] border-collapse text-left">
        <caption className="px-5 py-4 text-left text-sm text-slate-600">
          Showing {first}–{last} of {result.total} leads
        </caption>
        <thead className="bg-slate-100">
          <tr>
            {heads.map((head) => (
              <th
                key={head}
                scope="col"
                className="px-4 py-3 font-semibold text-slate-700 first:px-5 last:px-5"
              >
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((lead) => (
            <LeadTableRow key={lead.id} lead={lead} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pages({ result, params }: Pick<LeadListProps, "result" | "params">) {
  const link =
    "inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 font-semibold text-indigo-800 hover:bg-slate-50";
  return (
    <nav
      aria-label="Pages"
      className="mt-5 flex flex-wrap items-center justify-between gap-4"
    >
      {result.page > 1 ? (
        <Link href={listHref(params, result.page - 1)} className={link}>
          ← Newer
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-slate-600">
        Page {result.page} of {result.pageCount}
      </span>
      {result.page < result.pageCount ? (
        <Link href={listHref(params, result.page + 1)} className={link}>
          Older →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

function Empty({ result, params }: Pick<LeadListProps, "result" | "params">) {
  const filtered = Boolean(params.q || params.status || params.owner);
  const [heading, text, href, linkText] =
    result.total > 0
      ? [
          "This page is empty",
          "There are fewer leads than this page number.",
          listHref(params, 1),
          "Go to the first page",
        ]
      : filtered
        ? [
            "No leads match this search",
            "Try other words, or another status or owner.",
            "/leads",
            "Clear the search",
          ]
        : [
            "No leads yet",
            "New enquiries from the website form appear here, newest first.",
            null,
            null,
          ];
  return (
    <section
      aria-labelledby="empty-heading"
      className="mt-8 rounded-2xl border-2 border-dashed border-slate-300 bg-white p-8 text-center"
    >
      <h2 id="empty-heading" className="text-xl font-semibold">
        {heading}
      </h2>
      <p className="mx-auto mt-2 max-w-prose text-slate-600">{text}</p>
      {href && (
        <Link
          href={href}
          className="mt-4 inline-flex min-h-11 items-center font-semibold text-indigo-800 underline underline-offset-4"
        >
          {linkText}
        </Link>
      )}
    </section>
  );
}

export function LeadList({ result, params }: LeadListProps) {
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Leads
        </h1>
        <p className="text-slate-600">Newest first · 25 per page</p>
      </div>
      <SearchForm params={params} members={result.members} />
      {result.rows.length > 0 ? (
        <>
          <LeadTable result={result} />
          <Pages result={result} params={params} />
        </>
      ) : (
        <Empty result={result} params={params} />
      )}
    </>
  );
}
