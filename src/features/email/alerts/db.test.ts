// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { RpcClient } from "@/features/leads/intake/db";
import { DispatchDbError, createDispatchDb } from "./db";
import type { ClaimedJob } from "./dispatch";

// T014 — the dispatcher's database adapter with a fake client: the exact arguments it sends and
// how it treats replies the real database should never give.

vi.mock("server-only", () => ({}));

type Reply = { data: unknown; error: { code?: string } | null };

function fake(reply: Reply) {
  const rpc = vi.fn<RpcClient["rpc"]>(() => Promise.resolve(reply));
  return { rpc, db: createDispatchDb({ rpc }) };
}

const NOW = new Date("2026-11-30T12:00:00.000Z");
const ROW = {
  job_id: "11111111-1111-4111-8111-111111111111",
  kind: "new_lead",
  attempt: 2,
  first_attempt_at: "2026-11-30T11:00:00.123456+00:00",
  lead_id: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
  lead_name: "Ana",
  lead_company: "Acme",
  lead_service: null,
  received_at: "2026-11-30T10:59:00+00:00",
  recipient_email: "member@example.com",
  claimed_at: "2026-11-30T12:00:00.5+00:00",
};

const JOB: ClaimedJob = {
  jobId: ROW.job_id,
  kind: "new_lead",
  attempt: 2,
  firstAttemptAt: new Date("2026-11-30T11:00:00.123Z"),
  leadId: ROW.lead_id,
  leadName: "Ana",
  leadCompany: "Acme",
  leadService: null,
  receivedAt: new Date("2026-11-30T10:59:00.000Z"),
  recipientEmail: "member@example.com",
  claimedAt: new Date("2026-11-30T12:00:00.500Z"),
};

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DispatchDbError);
    return (error as DispatchDbError).code;
  }
  throw new Error("expected a rejection");
}

describe("claim", () => {
  it("sends the limit and the given clock, and maps each row", async () => {
    const { rpc, db } = fake({ data: [ROW], error: null });
    await expect(db.claim(20, NOW)).resolves.toEqual([JOB]);
    expect(rpc).toHaveBeenCalledWith("claim_alert_jobs", {
      p_limit: 20,
      p_now: "2026-11-30T12:00:00.000Z",
    });
  });

  it("sends no clock when none is given, so the database uses its own", async () => {
    const { rpc, db } = fake({ data: [], error: null });
    await db.claim(20);
    expect(rpc).toHaveBeenCalledWith("claim_alert_jobs", { p_limit: 20 });
  });

  it("returns no jobs for an empty reply", async () => {
    const { db } = fake({ data: [], error: null });
    await expect(db.claim(20, NOW)).resolves.toEqual([]);
  });

  it.each([
    ["a non-array reply", ROW],
    ["a null reply", null],
    ["an unknown kind", [{ ...ROW, kind: "digest" }]],
    ["an id that is not a uuid", [{ ...ROW, job_id: "x" }]],
    ["a missing recipient", [{ ...ROW, recipient_email: "" }]],
    ["a bad timestamp", [{ ...ROW, received_at: "yesterday" }]],
  ])("refuses %s (BAD_ROW)", async (_label, data) => {
    const { db } = fake({ data, error: null });
    expect(await codeOf(db.claim(20, NOW))).toBe("BAD_ROW");
  });

  it("keeps only a SQLSTATE-shaped code from a database error", async () => {
    expect(
      await codeOf(
        fake({ data: null, error: { code: "42501" } }).db.claim(1, NOW),
      ),
    ).toBe("42501");
    expect(
      await codeOf(
        fake({ data: null, error: { code: "member@example.com" } }).db.claim(
          1,
          NOW,
        ),
      ),
    ).toBe("UNKNOWN");
  });
});

describe("finish", () => {
  it("records a send with the job's lease (its attempt number) and no error code", async () => {
    const { rpc, db } = fake({ data: true, error: null });
    await expect(db.finish(JOB, { outcome: "sent" })).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("finish_alert_job", {
      p_job: JOB.jobId,
      p_attempt: 2,
      p_outcome: "sent",
      p_next_attempt_at: null,
      p_error_code: null,
    });
  });

  it("records a retry with its time and code, and a give-up with its code", async () => {
    const { rpc, db } = fake({ data: true, error: null });
    await db.finish(JOB, {
      outcome: "retry",
      nextAttemptAt: new Date("2026-11-30T12:05:00.000Z"),
      code: "HTTP_500",
    });
    await db.finish(JOB, { outcome: "failed", code: "TIMEOUT" });
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_outcome: "retry",
      p_next_attempt_at: "2026-11-30T12:05:00.000Z",
      p_error_code: "HTTP_500",
    });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_outcome: "failed",
      p_next_attempt_at: null,
      p_error_code: "TIMEOUT",
    });
  });

  it("returns false when the lease was lost", async () => {
    await expect(
      fake({ data: false, error: null }).db.finish(JOB, { outcome: "sent" }),
    ).resolves.toBe(false);
  });

  it.each([["true"], [1], [null]])(
    "refuses a reply that is not a boolean (%j)",
    async (data) => {
      expect(
        await codeOf(
          fake({ data, error: null }).db.finish(JOB, { outcome: "sent" }),
        ),
      ).toBe("BAD_ROW");
    },
  );

  it("throws the SQLSTATE on a database error", async () => {
    expect(
      await codeOf(
        fake({ data: null, error: { code: "P0001" } }).db.finish(JOB, {
          outcome: "sent",
        }),
      ),
    ).toBe("P0001");
  });
});
