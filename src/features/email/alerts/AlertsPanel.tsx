import Link from "next/link";
import { formatWhen } from "@/features/leads/display";
import type { AlertList, AlertRow, AlertTotals } from "./panel";

// T023 — the alerts panel: the new-lead emails that still need attention. Pending ones are being
// retried; stuck ones have been due for a while and nobody sent them (the retry job may be down,
// decision #22); failed ones gave up after 24 hours. The state is a word in a tinted pill, never
// colour alone.

const PILL =
  "inline-block rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap";
const STATES: Readonly<
  Record<AlertRow["state"], { label: string; tint: string }>
> = {
  pending: { label: "Pending", tint: "bg-slate-100 text-slate-800" },
  stuck: { label: "Stuck", tint: "bg-amber-100 text-amber-900" },
  failed: { label: "Failed", tint: "bg-red-100 text-red-900" },
};
const KINDS: Readonly<Record<AlertRow["kind"], string>> = {
  new_lead: "New lead",
  repeat_enquiry: "Repeat enquiry",
};
const HEADS = [
  "Lead",
  "Recipient",
  "Alert",
  "State",
  "Attempts",
  "Next attempt",
  "Last error",
];

/** Counted over every pending and failed alert, not only the rows on the page. */
function Summary({ totals }: { readonly totals: AlertTotals }) {
  return (
    <p className="text-slate-600">
      {`${totals.pending} pending · ${totals.stuck} stuck · ${totals.failed} failed`}
    </p>
  );
}

export function AlertsPanel({ rows, totals }: AlertList) {
  const total = totals.pending + totals.stuck + totals.failed;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Alerts
        </h1>
        <Summary totals={totals} />
      </div>
      <p className="mt-2 max-w-3xl text-slate-600">
        New-lead emails that still need attention. Stuck means due for more than
        10 minutes and not sent: check that the retry job is running (or that a
        large backlog is being worked through).
      </p>
      {rows.length === 0 ? (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-8">
          <p className="text-lg font-semibold text-slate-900">
            {total === 0
              ? "No pending or failed alerts."
              : "The alerts changed while this page loaded. Refresh to see them."}
          </p>
        </section>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-[58rem] border-collapse text-left">
            <caption className="px-5 py-4 text-left text-sm text-slate-600">
              {`Showing ${rows.length} of ${total} · most overdue first, then failed (newest first)`}
            </caption>
            <thead className="bg-slate-100">
              <tr>
                {HEADS.map((head) => (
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
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-slate-200">
                  <td className="px-5 py-3.5">
                    <Link
                      href={`/leads/${row.leadId}`}
                      className="font-semibold text-indigo-800 underline-offset-2 hover:underline"
                    >
                      {row.leadName}
                    </Link>
                  </td>
                  <td className="px-4 py-3.5 text-slate-700">
                    {row.recipient}
                  </td>
                  <td className="px-4 py-3.5 text-slate-700">
                    {KINDS[row.kind]}
                  </td>
                  <td className="px-4 py-3.5">
                    <span className={`${PILL} ${STATES[row.state].tint}`}>
                      {STATES[row.state].label}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-slate-700">{row.attempts}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap text-slate-700">
                    {row.state === "failed"
                      ? "—"
                      : formatWhen(row.nextAttemptAt)}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-sm text-slate-700">
                    {row.errorCode ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
