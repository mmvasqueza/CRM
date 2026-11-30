import "server-only";
import { log } from "@/lib/log";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  createCaptureAdapter,
  createResendAdapter,
  type MailAdapter,
  type MailMessage,
} from "../mail";
import { readAlertsConfig, type MailSettings } from "./config";
import { createDispatchDb } from "./db";
import { dispatchAlerts, type DispatchCounts } from "./dispatch";

// T014 — one dispatch run, as the intake's after() hook and POST /api/alerts/dispatch both start
// it. With MAIL_PROVIDER=capture, mail lands in one in-memory box per server process (tests, E2E).

const captureBox = createCaptureAdapter();

/** What the capture adapter has kept so far (tests and E2E read it). */
export function capturedMail(): readonly MailMessage[] {
  return captureBox.sent;
}

function mailAdapter(settings: MailSettings): MailAdapter {
  return settings.provider === "capture"
    ? captureBox
    : createResendAdapter({ apiKey: settings.apiKey, from: settings.from });
}

/** Runs one dispatch. Throws when the settings are missing or the database fails. */
export async function runAlertDispatch(
  options: { limit?: number; now?: Date } = {},
): Promise<DispatchCounts> {
  const config = readAlertsConfig();
  const counts = await dispatchAlerts(
    {
      db: createDispatchDb(createAdminSupabase()),
      mail: mailAdapter(config.mail),
      appUrl: config.appUrl,
      log,
    },
    options,
  );
  return counts;
}

/**
 * For the intake's after() hook: never throws. A failure here only delays the alert — the
 * job stays pending and the scheduled retry (T015) sends it (AC22).
 */
export async function runAlertDispatchQuietly(): Promise<void> {
  try {
    await runAlertDispatch();
  } catch {
    log.error({ outcome: "ALERT_DISPATCH_FAILED" });
  }
}
