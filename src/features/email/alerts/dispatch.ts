import "server-only";
import type { LogEntry } from "@/lib/log";
import { MailError, type MailAdapter } from "../mail";
import { renderAlert, type AlertKind } from "./template";

// T014 — sends due alert jobs (AC21) and retries failures for 24 h, then marks them failed
// (AC22, AC29). The database leases each claimed job, so two dispatchers never send one twice.

export interface ClaimedJob {
  readonly jobId: string;
  readonly kind: AlertKind;
  readonly attempt: number;
  readonly firstAttemptAt: Date;
  readonly leadId: string;
  readonly leadName: string;
  readonly leadCompany: string;
  readonly leadService: string | null;
  readonly receivedAt: Date;
  readonly recipientEmail: string;
  /** The database's clock at the claim: backoff and the 24 h give-up are measured on it. */
  readonly claimedAt: Date;
}

export type JobOutcome =
  | { readonly outcome: "sent" }
  | {
      readonly outcome: "retry";
      readonly nextAttemptAt: Date;
      readonly code: string;
    }
  | { readonly outcome: "failed"; readonly code: string };

export interface DispatchDb {
  /** Without `now` the database uses its own clock (the one jobs are created with). */
  claim(limit: number, now?: Date): Promise<readonly ClaimedJob[]>;
  /** False when the job's lease was lost (another dispatcher took it over). */
  finish(job: ClaimedJob, result: JobOutcome): Promise<boolean>;
}

export interface DispatchCounts {
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
}

/** Minutes to wait after the 1st, 2nd, 3rd… failed attempt (plan §3); 60 from then on. */
export const BACKOFF_MINUTES = [1, 2, 5, 10, 30, 60] as const;
/** A job still failing this long after its first attempt is given up (AC29). */
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_LIMIT = 20;

const MINUTE_MS = 60 * 1000;

export function retryDelayMs(attempt: number): number {
  const index = Math.min(Math.max(attempt, 1), BACKOFF_MINUTES.length) - 1;
  return (BACKOFF_MINUTES[index] ?? 60) * MINUTE_MS;
}

// Measured on the database's clock at the claim, never on this server's (they can disagree).
function outcomeAfterFailure(job: ClaimedJob, code: string): JobOutcome {
  const now = job.claimedAt;
  if (now.getTime() - job.firstAttemptAt.getTime() >= GIVE_UP_AFTER_MS) {
    return { outcome: "failed", code };
  }
  return {
    outcome: "retry",
    nextAttemptAt: new Date(now.getTime() + retryDelayMs(job.attempt)),
    code,
  };
}

export interface DispatchDeps {
  readonly db: DispatchDb;
  readonly mail: MailAdapter;
  readonly appUrl: string;
  readonly log: { info(e: LogEntry): void; error(e: LogEntry): void };
}

export async function dispatchAlerts(
  deps: DispatchDeps,
  { limit = DEFAULT_LIMIT, now }: { limit?: number; now?: Date } = {},
): Promise<DispatchCounts> {
  const jobs = await deps.db.claim(limit, now);
  let sent = 0;
  let retried = 0;
  let failed = 0;

  for (const job of jobs) {
    let result: JobOutcome;
    try {
      const mail = renderAlert({
        lead: {
          id: job.leadId,
          name: job.leadName,
          company: job.leadCompany,
          service: job.leadService,
          receivedAt: job.receivedAt,
        },
        kind: job.kind,
        appUrl: deps.appUrl,
      });
      await deps.mail.send({
        to: job.recipientEmail,
        ...mail,
        idempotencyKey: `alert/${job.jobId}`,
      });
      result = { outcome: "sent" };
    } catch (error) {
      result = outcomeAfterFailure(
        job,
        error instanceof MailError ? error.code : "SEND_FAILED",
      );
    }

    // A lost lease means another dispatcher owns the job now; it is not counted here.
    if (!(await deps.db.finish(job, result))) continue;
    if (result.outcome === "sent") sent++;
    else if (result.outcome === "retry") retried++;
    else failed++;
    deps.log.info({
      leadId: job.leadId,
      outcome: `ALERT_${result.outcome.toUpperCase()}`,
    });
  }

  return { sent, retried, failed };
}
