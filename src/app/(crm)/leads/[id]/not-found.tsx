import Link from "next/link";

// T020 — shown for a lead that does not exist (deleted, or a wrong address). The same words as the
// lead actions' NOT_FOUND message (plan, T021).

export default function LeadNotFound() {
  return (
    <section
      aria-labelledby="lead-not-found-heading"
      className="rounded-2xl border border-slate-200 bg-white p-8"
    >
      <h1 id="lead-not-found-heading" className="text-xl font-semibold">
        This lead no longer exists.
      </h1>
      <p className="mt-2 text-slate-600">
        It may have been deleted, or the address is wrong.
      </p>
      <Link
        href="/leads"
        className="mt-4 inline-flex min-h-11 items-center font-semibold text-indigo-800 underline underline-offset-4"
      >
        ← All leads
      </Link>
    </section>
  );
}
