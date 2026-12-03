import "server-only";
import { z } from "zod";

// T014 — the alert sender's settings, checked at the boundary (P9). Email is sent only when
// MAIL_PROVIDER says how: a stack without it (local tests, CI) can never mail anyone, which
// settles decision queue #20. Errors name the variable, never its value.

export type MailSettings =
  | { readonly provider: "capture" }
  | {
      readonly provider: "resend";
      readonly apiKey: string;
      readonly from: string;
    };

export interface AlertsConfig {
  readonly appUrl: string;
  readonly dispatchSecret: string;
  readonly mail: MailSettings;
}

// The pg_cron job sends this as a bearer token; 32 characters is the floor for a random secret.
const MIN_SECRET_LENGTH = 32;

const base = z.object({
  APP_URL: z.url({ protocol: /^https?$/ }),
  ALERTS_DISPATCH_SECRET: z.string().min(MIN_SECRET_LENGTH),
  MAIL_PROVIDER: z.enum(["capture", "resend"]),
});

const resend = z.object({
  RESEND_API_KEY: z.string().startsWith("re_"),
  MAIL_FROM: z.string().min(1),
});

type Source = Readonly<Record<string, string | undefined>>;

function cleaned(source: Source): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(source).map(([name, value]) => [
      name,
      value?.trim() || undefined,
    ]),
  );
}

function fail(issues: readonly z.core.$ZodIssue[]): never {
  const names = [...new Set(issues.map((issue) => String(issue.path[0])))];
  throw new Error(`Invalid environment variable(s): ${names.join(", ")}`);
}

export function parseAlertsConfig(source: Source): AlertsConfig {
  const values = cleaned(source);
  const parsed = base.safeParse(values);
  if (!parsed.success) fail(parsed.error.issues);
  const settings = {
    appUrl: parsed.data.APP_URL,
    dispatchSecret: parsed.data.ALERTS_DISPATCH_SECRET,
  };
  if (parsed.data.MAIL_PROVIDER === "capture") {
    // In production, capture would mark alerts sent while mailing nobody (security review).
    if (values.VERCEL_ENV === "production") {
      throw new Error(
        "Invalid environment variable(s): MAIL_PROVIDER (capture is not allowed in production)",
      );
    }
    return { ...settings, mail: { provider: "capture" } };
  }
  const keys = resend.safeParse(values);
  if (!keys.success) fail(keys.error.issues);
  return {
    ...settings,
    mail: {
      provider: "resend",
      apiKey: keys.data.RESEND_API_KEY,
      from: keys.data.MAIL_FROM,
    },
  };
}

export function readAlertsConfig(): AlertsConfig {
  return parseAlertsConfig({
    APP_URL: process.env.APP_URL,
    ALERTS_DISPATCH_SECRET: process.env.ALERTS_DISPATCH_SECRET,
    MAIL_PROVIDER: process.env.MAIL_PROVIDER,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    MAIL_FROM: process.env.MAIL_FROM,
    VERCEL_ENV: process.env.VERCEL_ENV,
  });
}

/** Only the dispatch secret: the route checks the caller before it reads any other setting. */
export function readDispatchSecret(): string {
  const result = base.shape.ALERTS_DISPATCH_SECRET.safeParse(
    process.env.ALERTS_DISPATCH_SECRET?.trim() || undefined,
  );
  if (!result.success) {
    throw new Error("Invalid environment variable(s): ALERTS_DISPATCH_SECRET");
  }
  return result.data;
}
