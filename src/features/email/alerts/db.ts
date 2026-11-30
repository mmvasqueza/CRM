import "server-only";
import { z } from "zod";
import type { RpcClient } from "@/features/leads/intake/db";
import type { ClaimedJob, DispatchDb, JobOutcome } from "./dispatch";

// T014 — the dispatcher's two database calls (migration 20261130120000_alert_dispatch.sql),
// service role only. Rows are checked with Zod: a reply of the wrong shape is refused, never
// guessed at. Errors keep the SQLSTATE only.

export class DispatchDbError extends Error {
  constructor(readonly code: string) {
    super(`alert dispatch database call failed (${code})`);
    this.name = "DispatchDbError";
  }
}

const row = z.object({
  job_id: z.uuid(),
  kind: z.enum(["new_lead", "repeat_enquiry"]),
  attempt: z.number().int().min(1),
  first_attempt_at: z.iso.datetime({ offset: true }),
  lead_id: z.uuid(),
  lead_name: z.string(),
  lead_company: z.string(),
  lead_service: z.string().nullable(),
  received_at: z.iso.datetime({ offset: true }),
  recipient_email: z.string().min(1),
  claimed_at: z.iso.datetime({ offset: true }),
});

function codeOf(error: { code?: string }): string {
  return typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)
    ? error.code
    : "UNKNOWN";
}

function toJob(data: z.infer<typeof row>): ClaimedJob {
  return {
    jobId: data.job_id,
    kind: data.kind,
    attempt: data.attempt,
    firstAttemptAt: new Date(data.first_attempt_at),
    leadId: data.lead_id,
    leadName: data.lead_name,
    leadCompany: data.lead_company,
    leadService: data.lead_service,
    receivedAt: new Date(data.received_at),
    recipientEmail: data.recipient_email,
    claimedAt: new Date(data.claimed_at),
  };
}

function finishArgs(job: ClaimedJob, result: JobOutcome) {
  return {
    p_job: job.jobId,
    p_attempt: job.attempt,
    p_outcome: result.outcome,
    p_next_attempt_at:
      result.outcome === "retry" ? result.nextAttemptAt.toISOString() : null,
    p_error_code: result.outcome === "sent" ? null : result.code,
  };
}

export function createDispatchDb(client: RpcClient): DispatchDb {
  return {
    async claim(limit, now) {
      // No clock from the app unless a caller (a test) fixes one: the database's own now() is
      // the clock the jobs were created with.
      const { data, error } = await client.rpc(
        "claim_alert_jobs",
        now ? { p_limit: limit, p_now: now.toISOString() } : { p_limit: limit },
      );
      if (error) throw new DispatchDbError(codeOf(error));
      const rows = z.array(row).safeParse(data);
      if (!rows.success) throw new DispatchDbError("BAD_ROW");
      return rows.data.map(toJob);
    },

    async finish(job, result) {
      const { data, error } = await client.rpc(
        "finish_alert_job",
        finishArgs(job, result),
      );
      if (error) throw new DispatchDbError(codeOf(error));
      if (typeof data !== "boolean") throw new DispatchDbError("BAD_ROW");
      return data;
    },
  };
}
