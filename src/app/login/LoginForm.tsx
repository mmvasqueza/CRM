"use client";

import { useActionState } from "react";
import { requestSignInLinkAction } from "@/features/auth/actions";
import type { SignInState } from "@/features/auth/messages";

// T016 — the sign-in form: one labelled email field. The answer area is always in the page
// (role="status"), so screen readers announce it as soon as it fills (WCAG 2.2 AA).

const initial: SignInState = { status: "idle", message: "" };

export function LoginForm() {
  const [state, action, isPending] = useActionState(
    requestSignInLinkAction,
    initial,
  );
  const tone = state.status === "invalid" ? "text-red-700" : "text-emerald-800";

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <label htmlFor="email" className="text-sm font-semibold text-slate-800">
        Email
      </label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        aria-describedby="sign-in-status"
        className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none focus-visible:border-indigo-600 focus-visible:ring-4 focus-visible:ring-indigo-200"
      />
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-indigo-700 px-4 py-3 text-base font-semibold text-white transition-colors hover:bg-indigo-800 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-indigo-300 disabled:cursor-wait disabled:opacity-70"
      >
        {isPending ? "Sending…" : "Email me a sign-in link"}
      </button>
      <p
        id="sign-in-status"
        role="status"
        className={`min-h-6 text-sm ${tone}`}
      >
        {state.message}
      </p>
    </form>
  );
}
