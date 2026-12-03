// T011 — intake guards (AC3, AC5). Both fail closed: when in doubt, the submission is refused.

export const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

// The intake p95 budget is 500 ms (P22); a verifier that hangs must not hold the request.
const DEFAULT_TIMEOUT_MS = 3_000;

export interface TurnstileOptions {
  readonly secret: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** True only when Cloudflare confirms the token. Any error, timeout or odd answer → false. */
export async function verifyTurnstile(
  token: string,
  ip: string | null,
  options: TurnstileOptions,
): Promise<boolean> {
  const secret = options.secret.trim();
  if (token === "" || secret === "") return false;

  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);

  const fetchFn = options.fetch ?? fetch;
  try {
    const response = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const result: unknown = await response.json();
    return (
      typeof result === "object" &&
      result !== null &&
      (result as { success?: unknown }).success === true
    );
  } catch {
    return false;
  }
}

/**
 * Reads INTAKE_ALLOWED_ORIGINS: a comma-separated list of exact origins such as
 * `https://digital-system-pros.vercel.app`. A bad entry throws naming the variable only.
 */
export function parseAllowedOrigins(value: string | undefined): string[] {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0 || !entries.every(isExactOrigin)) {
    throw new Error(
      "Invalid environment variable(s): INTAKE_ALLOWED_ORIGINS (comma-separated http(s) origins)",
    );
  }
  return entries;
}

// A plain DNS name or localhost: no wildcard or other characters a URL parser lets through.
const HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function isExactOrigin(entry: string): boolean {
  try {
    const url = new URL(entry);
    // `url.origin` drops paths, credentials, default ports and lower-cases the host, so an entry
    // equal to its own origin is exactly "scheme://host[:port]" as the browser sends it.
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      HOSTNAME.test(url.hostname) &&
      url.origin === entry
    );
  } catch {
    return false;
  }
}

/** Exact match against the configured list; a missing or "null" Origin is refused (AC5). */
export function isAllowedOrigin(
  origin: string | null,
  allowed: readonly string[],
): boolean {
  if (!origin) return false;
  return allowed.includes(origin);
}
