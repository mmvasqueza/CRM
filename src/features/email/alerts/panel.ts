import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// T023 — the alerts panel's data (AC22, AC29; decision #22). Read AS the signed-in viewer, so the
// database's RLS (active admins only) decides too; the admin check runs first, so a sales member
// is refused before anything is read. Only alerts that still need attention: pending and failed.
// The error column shows a CODE only — anything not shaped like one is shown as OTHER, so a
// provider's raw text (which could quote an address) never reaches the page.
//
// Order (review L-T023): pending alerts first, the most overdue at the top, so a stuck one can
// never be pushed off the page by newer failures; then failed ones, newest first. The totals are
// counted over every pending and failed alert, not just the rows shown.

/** A pending alert due for longer than this is stuck: the retry job runs every 2 minutes. */
export const STUCK_AFTER_MS = 10 * 60_000;
export const MAX_ROWS = 100;
const CODE_SHAPE = /^[A-Z][A-Z0-9_]{0,63}$/;
const COLUMNS =
  "id, kind, status, attempts, next_attempt_at, last_error_code, lead:leads!inner(id, name), recipient:members!inner(email)";

export interface AlertRow {
  readonly id: string;
  readonly leadId: string;
  readonly leadName: string;
  readonly recipient: string;
  readonly kind: "new_lead" | "repeat_enquiry";
  /** stuck: pending, but due for more than STUCK_AFTER_MS and still not sent. */
  readonly state: "pending" | "stuck" | "failed";
  readonly attempts: number;
  readonly nextAttemptAt: string;
  readonly errorCode: string | null;
}

export interface AlertTotals {
  readonly pending: number;
  readonly stuck: number;
  readonly failed: number;
}

export interface AlertList {
  readonly rows: readonly AlertRow[];
  readonly totals: AlertTotals;
}

const row = z.object({
  id: z.string(),
  kind: z.enum(["new_lead", "repeat_enquiry"]),
  status: z.enum(["pending", "failed"]),
  attempts: z.number(),
  next_attempt_at: z.string(),
  last_error_code: z.string().nullable(),
  lead: z.object({ id: z.string(), name: z.string() }),
  recipient: z.object({ email: z.string() }),
});

function safeCode(code: string | null): string | null {
  if (code === null) return null;
  return CODE_SHAPE.test(code) ? code : "OTHER";
}

function lookupFailed(error: { code?: string }): Error {
  return new Error(`alerts lookup failed (${error.code ?? "unknown"})`);
}

/** One state's count, each counted directly (never one count minus another: the five reads
 *  run at slightly different moments, and a difference could go negative — review L283). */
async function count(
  viewer: SupabaseClient,
  status: "pending" | "failed",
  due?: { readonly before?: string; readonly from?: string },
): Promise<number> {
  let query = viewer
    .from("alert_jobs")
    .select("id", { count: "exact", head: true })
    .eq("status", status);
  if (due?.before) query = query.lt("next_attempt_at", due.before);
  if (due?.from) query = query.gte("next_attempt_at", due.from);
  const { count: total, error } = await query;
  if (error) throw lookupFailed(error);
  // No count at all is a failed lookup, not "zero alerts" (it would hide a real backlog).
  if (total === null) throw lookupFailed({ code: "NO_COUNT" });
  return total;
}

export async function listAlertJobs(
  viewer: SupabaseClient,
  now: Date = new Date(),
): Promise<AlertList> {
  const admin = await viewer.rpc("is_active_admin");
  if (admin.error) throw new Error(`admin check failed (${admin.error.code})`);
  if (admin.data !== true) throw new Error("FORBIDDEN");

  const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();
  const [pending, failed, waitingTotal, stuckTotal, failedTotal] =
    await Promise.all([
      viewer
        .from("alert_jobs")
        .select(COLUMNS)
        .eq("status", "pending")
        .order("next_attempt_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(MAX_ROWS),
      viewer
        .from("alert_jobs")
        .select(COLUMNS)
        .eq("status", "failed")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MAX_ROWS),
      count(viewer, "pending", { from: stuckBefore }),
      count(viewer, "pending", { before: stuckBefore }),
      count(viewer, "failed"),
    ]);
  if (pending.error) throw lookupFailed(pending.error);
  if (failed.error) throw lookupFailed(failed.error);

  // An alert that failed between the two reads is in both lists: show it once, as failed.
  const failedRows = z.array(row).parse(failed.data ?? []);
  const failedIds = new Set(failedRows.map((job) => job.id));
  const pendingRows = z
    .array(row)
    .parse(pending.data ?? [])
    .filter((job) => !failedIds.has(job.id));
  const rows = [...pendingRows, ...failedRows]
    .slice(0, MAX_ROWS)
    .map((job): AlertRow => ({
      id: job.id,
      leadId: job.lead.id,
      leadName: job.lead.name,
      recipient: job.recipient.email,
      kind: job.kind,
      state:
        job.status === "failed"
          ? "failed"
          : Date.parse(job.next_attempt_at) < Date.parse(stuckBefore)
            ? "stuck"
            : "pending",
      attempts: job.attempts,
      nextAttemptAt: job.next_attempt_at,
      errorCode: safeCode(job.last_error_code),
    }));
  return {
    rows,
    totals: {
      pending: waitingTotal,
      stuck: stuckTotal,
      failed: failedTotal,
    },
  };
}
