import "server-only";
import { z } from "zod";
import { parseAllowedOrigins } from "./guards";

// T012 — the intake's own settings, checked at the boundary (P9). Errors name the variable only.

export interface IntakeConfig {
  readonly allowedOrigins: readonly string[];
  readonly turnstileSecret: string;
  readonly rateLimitSalt: string;
}

// The salt keeps the rate-limit key (sha256 of IP + salt) from being reversed by hashing every
// IPv4 address; 32 characters is the floor for a random secret.
const MIN_SALT_LENGTH = 32;

// Cloudflare's published test secrets (always pass / always fail / token spent). In production one
// of them would silently turn the spam challenge off, so production refuses them (T012 review).
const TURNSTILE_TEST_SECRET = /^[123]x0{31}AA$/;

const schema = z.object({
  TURNSTILE_SECRET_KEY: z.string().min(1),
  RATE_LIMIT_SALT: z.string().min(MIN_SALT_LENGTH),
});

type Source = Readonly<Record<string, string | undefined>>;

export function parseIntakeConfig(source: Source): IntakeConfig {
  const result = schema.safeParse({
    TURNSTILE_SECRET_KEY: source.TURNSTILE_SECRET_KEY?.trim() || undefined,
    RATE_LIMIT_SALT: source.RATE_LIMIT_SALT?.trim() || undefined,
  });
  if (!result.success) {
    const names = [
      ...new Set(result.error.issues.map((issue) => String(issue.path[0]))),
    ];
    throw new Error(`Invalid environment variable(s): ${names.join(", ")}`);
  }
  if (
    source.VERCEL_ENV === "production" &&
    TURNSTILE_TEST_SECRET.test(result.data.TURNSTILE_SECRET_KEY)
  ) {
    throw new Error(
      "Invalid environment variable(s): TURNSTILE_SECRET_KEY (a Cloudflare test secret in production)",
    );
  }
  return {
    allowedOrigins: parseAllowedOrigins(source.INTAKE_ALLOWED_ORIGINS),
    turnstileSecret: result.data.TURNSTILE_SECRET_KEY,
    rateLimitSalt: result.data.RATE_LIMIT_SALT,
  };
}

export function readIntakeConfig(): IntakeConfig {
  return parseIntakeConfig({
    INTAKE_ALLOWED_ORIGINS: process.env.INTAKE_ALLOWED_ORIGINS,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    RATE_LIMIT_SALT: process.env.RATE_LIMIT_SALT,
    VERCEL_ENV: process.env.VERCEL_ENV,
  });
}
