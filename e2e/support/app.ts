import { randomUUID } from "node:crypto";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { signedInCookies } from "../../tests/support/auth";
import {
  appEnvForLocalSupabase,
  localSupabase,
} from "../../tests/support/local-supabase";

// Shared by the end-to-end specs (T024–T026): the app's settings against the local Supabase, a
// signed-in browser, the website's form post, and the sign-in email in the local mailbox.
// Everything here talks only to this machine (localSupabase() refuses any other address).

export const APP_URL = "http://localhost:3000";
/** The website's origin as the CRM sees it in tests (allowed by INTAKE_ALLOWED_ORIGINS). */
export const WEBSITE_ORIGIN = "http://localhost:5173";

/**
 * The CRM's settings for an end-to-end run. Test-only values: the Turnstile secret is
 * Cloudflare's public "always passes" test key, mail is captured instead of sent.
 */
export function e2eAppEnv(): Record<string, string> {
  return {
    ...appEnvForLocalSupabase(),
    APP_URL,
    MAIL_PROVIDER: "capture",
    ALERTS_DISPATCH_SECRET: "e2e-only-dispatch-secret-not-for-any-real-use", // gitleaks:allow (test-only value)
    INTAKE_ALLOWED_ORIGINS: WEBSITE_ORIGIN,
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA", // gitleaks:allow (test-only value)
    RATE_LIMIT_SALT: "e2e-only-rate-limit-salt-not-for-any-real-use", // gitleaks:allow (test-only value)
  };
}

/** Puts a real session for this member into the browser (the token-hash exchange of /auth/confirm). */
export async function signIn(
  context: BrowserContext,
  email: string,
): Promise<void> {
  const jar = await signedInCookies(email);
  await context.addCookies(
    [...jar].map(([name, value]) => ({
      name,
      value,
      domain: "localhost",
      path: "/",
      httpOnly: false,
      sameSite: "Lax" as const,
    })),
  );
}

export interface EnquiryFields {
  readonly name: string;
  readonly company: string;
  readonly email: string;
  readonly phone?: string;
  readonly companySize?: string;
  readonly service?: string;
  readonly challenge: string;
  readonly language?: "es" | "en";
}

/**
 * Posts the website's contact form exactly as the website does (origin, consent v1, Turnstile
 * test token, empty honeypot). Each call looks like a different visitor, so the per-visitor rate
 * limit never trips across runs.
 */
export async function postEnquiry(
  request: APIRequestContext,
  fields: EnquiryFields,
): Promise<number> {
  const response = await request.post(`${APP_URL}/api/leads`, {
    headers: {
      origin: WEBSITE_ORIGIN,
      "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
    },
    data: {
      language: "es",
      phone: "",
      companySize: "",
      service: "",
      ...fields,
      consent: true,
      consentVersion: "v1",
      turnstileToken: `e2e-${randomUUID()}`,
      website: "",
    },
  });
  return response.status();
}

/** The sign-in link the CRM just emailed to this address (local mailbox). */
export async function signInLinkFor(email: string): Promise<string> {
  const { mailpitUrl } = localSupabase();
  for (let i = 0; i < 40; i++) {
    const search = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
    );
    const [message] =
      ((await search.json()) as { messages?: { ID: string }[] }).messages ?? [];
    if (message) {
      const full = (await (
        await fetch(`${mailpitUrl}/api/v1/message/${message.ID}`)
      ).json()) as { HTML: string };
      const href = /href="([^"]+)"/.exec(full.HTML)?.[1];
      if (href) return href.replaceAll("&amp;", "&");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("no sign-in email arrived");
}

/** The width of the page's content beyond the screen (0 = nothing sticks out sideways). */
export async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
}
