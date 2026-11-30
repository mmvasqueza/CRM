import "server-only";
import { createHash } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import type { LogEntry } from "@/lib/log";
import { IntakeDbError, type IntakeDb, type SubmitResult } from "./db";
import { isAllowedOrigin } from "./guards";
import { parseIntake, toSubmitPayload } from "./schema";

// T012 — POST /api/leads, the CRM's only unauthenticated write (P17). Checks run in the plan's
// order (§3): origin → body size → Zod → rate limit → honeypot → Turnstile → submit. The rate
// limit is counted before the two spam checks, so honeypot and Turnstile failures still count.

export interface IntakeDeps {
  readonly allowedOrigins: readonly string[];
  readonly rateLimitSalt: string;
  readonly db: IntakeDb;
  readonly verifyTurnstile: (
    token: string,
    ip: string | null,
  ) => Promise<boolean>;
  readonly log: { info(e: LogEntry): void; error(e: LogEntry): void };
  readonly now?: () => Date;
  readonly requestId?: () => string;
  /** Runs after a lead is recorded (T014 hooks alert dispatch here). Never awaited by the response. */
  readonly onRecorded?: (result: SubmitResult) => void;
}

// Far above any real form (challenge ≤ 5,000 characters, ≤ 4 bytes each, plus small fields),
// small enough that a flood of large bodies cannot tie the route up.
export const MAX_BODY_BYTES = 32 * 1024;

const RETRY_AFTER_SECONDS = 600;

export const MESSAGES = {
  // One message for every refusal a sender should not learn the reason for (spam, origin).
  refused: "We could not process this request.",
  validation: "Some fields are missing or invalid.",
  rateLimited: "Too many submissions. Please try again later.",
  internal: "Something went wrong. Please try again later.",
} as const;

interface ErrorBody {
  readonly code: string;
  readonly message: string;
  readonly fields?: readonly string[];
}

function envelope(
  status: number,
  error: ErrorBody | null,
  headers: Record<string, string>,
): Response {
  return Response.json(
    { success: error === null, data: null, error },
    { status, headers: { "cache-control": "no-store", ...headers } },
  );
}

function corsHeaders(origin: string): Record<string, string> {
  return { "access-control-allow-origin": origin, vary: "Origin" };
}

/**
 * The client IP. On Vercel the platform overwrites `x-forwarded-for` with the real client
 * address, so its first hop cannot be spoofed by the sender; behind any other proxy that
 * APPENDS to the header this would be attacker-controlled (deployment assumption, T012 review).
 */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get("x-real-ip")?.trim() || null;
}

/**
 * The eight hextets of an IPv6 address, or null when it is not one. The WHATWG URL parser puts the
 * address in canonical form first (lower case, any dotted IPv4 tail turned into two hextets), so
 * every spelling of one address expands the same way. A zone id (`%eth0`) is dropped.
 */
function ipv6Hextets(ip: string): string[] | null {
  const address = ip.split("%")[0] ?? "";
  if (!isIPv6(address)) return null;
  let canonical: string;
  try {
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = "", tail = ""] = canonical.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const fill = Array.from(
    { length: 8 - left.length - right.length },
    () => "0",
  );
  return [...left, ...fill, ...right];
}

/**
 * The rate-limit source. An IPv6 client usually owns a whole /64, so a fresh address per request
 * must not dodge the limit: IPv6 is keyed on its /64 prefix (T012 review). IPv4-mapped IPv6
 * (`::ffff:a.b.c.d`, in any spelling) counts as the IPv4 address.
 */
export function rateLimitSource(ip: string | null): string {
  if (!ip) return "unknown";
  if (isIPv4(ip)) return ip;
  const hextets = ipv6Hextets(ip);
  if (!hextets) return ip;
  if (hextets.slice(0, 5).every((h) => h === "0") && hextets[5] === "ffff") {
    const high = parseInt(hextets[6] ?? "0", 16);
    const low = parseInt(hextets[7] ?? "0", 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return `${hextets.slice(0, 4).join(":")}::/64`;
}

/** sha256(source + salt), hex: the only form of the IP that reaches the database (plan §3). */
export function rateLimitKey(ip: string | null, salt: string): string {
  return createHash("sha256")
    .update(`${rateLimitSource(ip)}${salt}`)
    .digest("hex");
}

async function readCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function createIntakeHandler(deps: IntakeDeps) {
  const now = deps.now ?? (() => new Date());
  const newRequestId = deps.requestId ?? (() => crypto.randomUUID());

  async function post(request: Request): Promise<Response> {
    const started = performance.now();
    const requestId = newRequestId();
    const done = (outcome: string, extra: Partial<LogEntry> = {}) => {
      const entry = {
        requestId,
        outcome,
        ms: performance.now() - started,
        ...extra,
      };
      if (outcome === "INTERNAL") deps.log.error(entry);
      else deps.log.info(entry);
    };

    const origin = request.headers.get("origin");
    if (!isAllowedOrigin(origin, deps.allowedOrigins) || origin === null) {
      done("ORIGIN");
      return envelope(
        403,
        { code: "FORBIDDEN", message: MESSAGES.refused },
        {},
      );
    }
    const cors = corsHeaders(origin);

    try {
      const text = await readCapped(request);
      const parsed =
        text === null
          ? { ok: false as const, fields: [] }
          : parseIntake(parseJson(text));
      if (!parsed.ok) {
        done("VALIDATION");
        return envelope(
          400,
          {
            code: "VALIDATION",
            message: MESSAGES.validation,
            fields: parsed.fields,
          },
          cors,
        );
      }

      const ip = clientIp(request.headers);
      const allowed = await deps.db.rateLimitHit(
        rateLimitKey(ip, deps.rateLimitSalt),
      );
      if (!allowed) {
        done("RATE_LIMITED");
        return envelope(
          429,
          { code: "RATE_LIMITED", message: MESSAGES.rateLimited },
          { ...cors, "retry-after": String(RETRY_AFTER_SECONDS) },
        );
      }

      if (parsed.data.website !== "") {
        done("SPAM_HONEYPOT");
        return envelope(
          403,
          { code: "FORBIDDEN", message: MESSAGES.refused },
          cors,
        );
      }
      if (!(await deps.verifyTurnstile(parsed.data.turnstileToken, ip))) {
        done("SPAM_TURNSTILE");
        return envelope(
          403,
          { code: "FORBIDDEN", message: MESSAGES.refused },
          cors,
        );
      }

      const result = await deps.db.submitEnquiry(
        toSubmitPayload(parsed.data, now()),
      );
      done(result.merged ? "MERGED" : "CREATED", { leadId: result.leadId });
      // The lead is committed: whatever the hook does, the visitor is told it was received, so a
      // retry never adds a duplicate enquiry (closing review).
      try {
        deps.onRecorded?.(result);
      } catch {
        deps.log.error({
          requestId,
          leadId: result.leadId,
          outcome: "HOOK_FAILED",
        });
      }
      return envelope(201, null, cors);
    } catch (error) {
      done(
        "INTERNAL",
        error instanceof IntakeDbError ? { code: error.code } : {},
      );
      return envelope(
        500,
        { code: "INTERNAL", message: MESSAGES.internal },
        cors,
      );
    }
  }

  function options(request: Request): Response {
    const origin = request.headers.get("origin");
    if (!isAllowedOrigin(origin, deps.allowedOrigins) || origin === null) {
      return new Response(null, { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin),
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      },
    });
  }

  return { post, options };
}
