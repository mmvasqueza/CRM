import type { Metadata } from "next";
import { SIGN_IN_REFUSED } from "@/features/auth/messages";
import { LoginForm } from "./LoginForm";

// /login (T016). Only the exact `?error=refused` the callback sends shows the generic refusal;
// nothing from the address is ever printed as text.

export const metadata: Metadata = { title: "Sign in — CRM" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { error } = await searchParams;
  const isRefused = error === "refused";

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-100 via-white to-indigo-50 px-4 py-12">
      <section
        aria-labelledby="sign-in-heading"
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-xl shadow-indigo-100"
      >
        <p className="text-xs font-semibold tracking-widest text-indigo-700 uppercase">
          Digital System Pros · CRM
        </p>
        <h1
          id="sign-in-heading"
          className="mt-2 text-3xl font-bold tracking-tight text-slate-900"
        >
          Sign in
        </h1>
        <p className="mt-2 mb-6 text-sm text-slate-600">
          We email you a one-time link. No password needed.
        </p>
        {isRefused && (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {SIGN_IN_REFUSED}
          </p>
        )}
        <LoginForm />
      </section>
    </main>
  );
}
