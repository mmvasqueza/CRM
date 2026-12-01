"use client";

// T019 — shown when a page cannot load (the database is unreachable, say). It never prints the
// error itself, which could reveal internals; the server keeps its own record of what failed.
// It sits at the app root, not in (crm)/, so it also catches a failure in the CRM layout, where
// the member check runs: a segment's own error screen cannot catch its own layout (review L242).

export default function CrmError({
  retry,
}: {
  readonly error: unknown;
  readonly retry: () => void;
}) {
  return (
    <section
      role="alert"
      aria-labelledby="crm-error-heading"
      className="rounded-2xl border border-red-200 bg-red-50 p-8"
    >
      <h1 id="crm-error-heading" className="text-xl font-semibold text-red-900">
        We could not load this page.
      </h1>
      <p className="mt-2 text-red-900">
        Please try again in a moment. If it keeps happening, tell an admin.
      </p>
      <button
        type="button"
        onClick={() => retry()}
        className="mt-4 min-h-11 rounded-lg bg-red-800 px-5 font-semibold text-white hover:bg-red-900"
      >
        Try again
      </button>
    </section>
  );
}
