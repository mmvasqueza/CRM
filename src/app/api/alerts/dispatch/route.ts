import { createHash, timingSafeEqual } from "node:crypto";
import { log } from "@/lib/log";
import { readDispatchSecret } from "@/features/email/alerts/config";
import { runAlertDispatch } from "@/features/email/alerts/run";

// POST /api/alerts/dispatch — sends due alert jobs (plan §3). Called every 2 minutes by pg_cron
// (T015) with `Authorization: Bearer ${ALERTS_DISPATCH_SECRET}`; anything else gets 401.

const GENERIC = "Something went wrong. Please try again later.";

function envelope(
  status: number,
  data: unknown,
  error: { code: string; message: string } | null,
): Response {
  return Response.json(
    { success: error === null, data, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

/** Constant-time check of `Bearer <secret>`: hashing first makes both sides the same length. */
function authorized(header: string | null, secret: string): boolean {
  const match = /^Bearer (\S+)$/.exec(header ?? "");
  if (!match?.[1]) return false;
  const given = createHash("sha256").update(match[1]).digest();
  const expected = createHash("sha256").update(secret).digest();
  return timingSafeEqual(given, expected);
}

export async function POST(request: Request): Promise<Response> {
  let secret: string;
  try {
    // Only the secret first: an unknown caller learns nothing about the other settings.
    secret = readDispatchSecret();
  } catch {
    log.error({ outcome: "MISCONFIGURED" });
    return envelope(500, null, { code: "INTERNAL", message: GENERIC });
  }

  if (!authorized(request.headers.get("authorization"), secret)) {
    log.info({ outcome: "UNAUTHORIZED" });
    return envelope(401, null, {
      code: "UNAUTHORIZED",
      message: "Not allowed.",
    });
  }

  try {
    const counts = await runAlertDispatch();
    log.info({ outcome: "ALERT_DISPATCH" });
    return envelope(200, counts, null);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : undefined;
    log.error({ outcome: "INTERNAL", code });
    return envelope(500, null, { code: "INTERNAL", message: GENERIC });
  }
}
