import "server-only";
import type { SubmitPayload } from "./schema";

// T012 — the intake's two database calls (T007 functions, service role only). Errors keep the
// SQLSTATE code and nothing else: the database's message can carry row data (T007 L112).

export interface SubmitResult {
  readonly leadId: string;
  readonly merged: boolean;
  readonly alertRecipients: readonly string[];
}

export interface IntakeDb {
  rateLimitHit(keyHash: string): Promise<boolean>;
  submitEnquiry(payload: SubmitPayload): Promise<SubmitResult>;
}

export class IntakeDbError extends Error {
  constructor(readonly code: string) {
    super(`intake database call failed (${code})`);
    this.name = "IntakeDbError";
  }
}

// What a supabase-js client gives back from `.rpc()`; narrowed so a fake can stand in for tests.
export interface RpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string } | null;
  }>;
}

// SQLSTATE 40001: submit_enquiry lost a race for the same email after its own retries
// (INTAKE_RETRY_EXHAUSTED). Trying the whole call again is safe: nothing was written.
const SERIALIZATION_FAILURE = "40001";
const SUBMIT_ATTEMPTS = 3;

function codeOf(error: { code?: string }): string {
  return typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)
    ? error.code
    : "UNKNOWN";
}

function toSubmitResult(data: unknown): SubmitResult {
  const row: unknown = Array.isArray(data) ? data[0] : undefined;
  if (typeof row !== "object" || row === null)
    throw new IntakeDbError("NO_ROW");
  const { lead_id, merged, alert_recipients } = row as Record<string, unknown>;
  if (
    typeof lead_id !== "string" ||
    typeof merged !== "boolean" ||
    !Array.isArray(alert_recipients)
  ) {
    throw new IntakeDbError("BAD_ROW");
  }
  return {
    leadId: lead_id,
    merged,
    alertRecipients: alert_recipients.map(String),
  };
}

export function createIntakeDb(client: RpcClient): IntakeDb {
  return {
    async rateLimitHit(keyHash) {
      const { data, error } = await client.rpc("rate_limit_hit", {
        p_key_hash: keyHash,
      });
      if (error) throw new IntakeDbError(codeOf(error));
      if (typeof data !== "boolean") throw new IntakeDbError("BAD_ROW");
      return data;
    },

    async submitEnquiry(payload) {
      let lastCode = "UNKNOWN";
      for (let attempt = 1; attempt <= SUBMIT_ATTEMPTS; attempt++) {
        const { data, error } = await client.rpc("submit_enquiry", {
          p: payload,
        });
        if (!error) return toSubmitResult(data);
        lastCode = codeOf(error);
        if (lastCode !== SERIALIZATION_FAILURE) break;
      }
      throw new IntakeDbError(lastCode);
    },
  };
}
