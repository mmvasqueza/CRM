import { z } from "zod";

// T009 — the website's contact form body, checked at the intake boundary (constitution P9).
// Limits match the database columns (leads/enquiries CHECKs), so anything accepted here is
// accepted there. A refusal carries the NAMES of the wrong fields only (AC2), never a value.

export const INTAKE_LIMITS = {
  name: 200,
  company: 200,
  // RFC 5321 path limit; the database has no length cap of its own (T007 L110).
  email: 254,
  phone: 30,
  challenge: 5000,
  consentVersion: 20,
  // Bounds for the two anti-spam fields, so neither becomes an unbounded input.
  honeypot: 500,
  turnstileToken: 4096,
} as const;

export const COMPANY_SIZES = ["micro", "pequena", "mediana", "grande"] as const;
export const SERVICES = [
  "gestion",
  "web",
  "apps",
  "ia",
  "automatizacion",
] as const;
export const LANGUAGES = ["es", "en"] as const;

/** Compare emails trimmed and lower-cased (AC25), as the database does in `submit_enquiry`. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Postgres jsonb cannot hold U+0000, so a NUL would fail inside submit_enquiry as a 500.
// Refused here instead, as a field error (T009 review).
const NO_NUL = /^[^\u0000]*$/;
const text = (max: number) => z.string().trim().max(max).regex(NO_NUL);

const requiredText = (max: number) => text(max).min(1);

// An optional field the website may send as "" (an unselected select, an empty input).
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? undefined : value,
    schema.optional(),
  );

// Field order here is the order field names are reported in.
export const intakeSchema = z.object({
  name: requiredText(INTAKE_LIMITS.name),
  company: requiredText(INTAKE_LIMITS.company),
  email: z
    .string()
    .trim()
    .max(INTAKE_LIMITS.email)
    .pipe(z.email())
    .transform(normalizeEmail),
  phone: optional(text(INTAKE_LIMITS.phone)),
  companySize: optional(z.enum(COMPANY_SIZES)),
  service: optional(z.enum(SERVICES)),
  challenge: requiredText(INTAKE_LIMITS.challenge),
  language: z.enum(LANGUAGES),
  consent: z.literal(true),
  consentVersion: requiredText(INTAKE_LIMITS.consentVersion),
  // Missing anti-spam fields are not field errors: the route refuses them as spam (403),
  // after the rate limit has counted the attempt.
  turnstileToken: z.string().max(INTAKE_LIMITS.turnstileToken).default(""),
  website: z.string().max(INTAKE_LIMITS.honeypot).default(""),
});

export type IntakeBody = z.infer<typeof intakeSchema>;

export type IntakeResult =
  | { readonly ok: true; readonly data: IntakeBody }
  | { readonly ok: false; readonly fields: readonly string[] };

export function parseIntake(body: unknown): IntakeResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, fields: [] };
  }
  const result = intakeSchema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };
  const wrong = new Set(
    result.error.issues.map((issue) => String(issue.path[0])),
  );
  const fields = Object.keys(intakeSchema.shape).filter((name) =>
    wrong.has(name),
  );
  return { ok: false, fields };
}

/** The `p` argument of `public.submit_enquiry` (T007). No channel: the database sets it (AC31). */
export interface SubmitPayload {
  readonly name: string;
  readonly company: string;
  readonly email: string;
  readonly phone: string | null;
  readonly company_size: string | null;
  readonly service: string | null;
  readonly challenge: string;
  readonly language: string;
  readonly consent_at: string;
  readonly consent_version: string;
}

export function toSubmitPayload(
  body: IntakeBody,
  consentAt: Date,
): SubmitPayload {
  return {
    name: body.name,
    company: body.company,
    email: body.email,
    phone: body.phone ?? null,
    company_size: body.companySize ?? null,
    service: body.service ?? null,
    challenge: body.challenge,
    language: body.language,
    consent_at: consentAt.toISOString(),
    consent_version: body.consentVersion,
  };
}
