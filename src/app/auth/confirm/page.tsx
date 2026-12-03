import type { Metadata } from "next";
import Link from "next/link";
import { confirmSignIn } from "@/features/auth/actions";
import { SIGN_IN_REFUSED } from "@/features/auth/messages";

// /auth/confirm (T016) — where the emailed link lands. Opening the page uses nothing: the token
// is only spent when the person presses "Sign in" (a POST), so mail scanners and link previews
// that open the link cannot burn it (security review, decision #24).

export const metadata: Metadata = { title: "Confirm sign-in — CRM" };

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token_hash: tokenHash, type } = await searchParams;
  const isValid =
    typeof tokenHash === "string" && tokenHash !== "" && type === "email";

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-100 via-white to-indigo-50 px-4 py-12">
      <section
        aria-labelledby="confirm-heading"
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-xl shadow-indigo-100"
      >
        <h1
          id="confirm-heading"
          className="text-3xl font-bold tracking-tight text-slate-900"
        >
          Sign in
        </h1>
        {isValid ? (
          <form action={confirmSignIn} className="mt-6 flex flex-col gap-4">
            <input type="hidden" name="token_hash" value={tokenHash} />
            <p className="text-sm text-slate-600">
              Press the button to finish signing in to the CRM.
            </p>
            <button
              type="submit"
              className="rounded-lg bg-indigo-700 px-4 py-3 text-base font-semibold text-white transition-colors hover:bg-indigo-800 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-indigo-300"
            >
              Sign in
            </button>
          </form>
        ) : (
          <p
            role="alert"
            className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {SIGN_IN_REFUSED}{" "}
            <Link href="/login" className="font-semibold underline">
              Back to sign in
            </Link>
          </p>
        )}
      </section>
    </main>
  );
}
