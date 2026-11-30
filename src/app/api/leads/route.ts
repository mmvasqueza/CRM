import { after } from "next/server";
import { log } from "@/lib/log";
import { runAlertDispatchQuietly } from "@/features/email/alerts/run";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { readIntakeConfig } from "@/features/leads/intake/config";
import { createIntakeDb } from "@/features/leads/intake/db";
import { verifyTurnstile } from "@/features/leads/intake/guards";
import { MESSAGES, createIntakeHandler } from "@/features/leads/intake/handler";

// POST /api/leads — the website's contact form (plan §3). Settings are read per request, so a
// missing or bad one is a generic 500 here, never a crash or a leaked variable value.

function handler() {
  const config = readIntakeConfig();
  return createIntakeHandler({
    allowedOrigins: config.allowedOrigins,
    rateLimitSalt: config.rateLimitSalt,
    db: createIntakeDb(createAdminSupabase()),
    verifyTurnstile: (token, ip) =>
      verifyTurnstile(token, ip, { secret: config.turnstileSecret }),
    log,
    // Alerts go out after the response, never inside it (P22); a failure only delays them (AC22).
    onRecorded: () => after(runAlertDispatchQuietly),
  });
}

function misconfigured(): Response {
  log.error({ outcome: "MISCONFIGURED" });
  return Response.json(
    {
      success: false,
      data: null,
      error: { code: "INTERNAL", message: MESSAGES.internal },
    },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  let intake;
  try {
    intake = handler();
  } catch {
    return misconfigured();
  }
  return intake.post(request);
}

export function OPTIONS(request: Request): Response {
  let intake;
  try {
    intake = handler();
  } catch {
    return misconfigured();
  }
  return intake.options(request);
}
