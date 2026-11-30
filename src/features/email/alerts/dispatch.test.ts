// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { MailError, createCaptureAdapter, type MailAdapter } from "../mail";
import {
  BACKOFF_MINUTES,
  GIVE_UP_AFTER_MS,
  dispatchAlerts,
  retryDelayMs,
  type ClaimedJob,
  type DispatchDb,
  type JobOutcome,
} from "./dispatch";

// T014 — the dispatcher with a fake clock, a fake database and a mail adapter that throws
// (plan §5). The real claim/finish functions are covered by supabase/tests/alert_dispatch.test.sql.

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-11-30T12:00:00.000Z");
const APP_URL = "https://crm.example.com";
const MIN = 60 * 1000;

function job(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    jobId: "11111111-1111-4111-8111-111111111111",
    kind: "new_lead",
    attempt: 1,
    firstAttemptAt: NOW,
    leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
    leadName: "Ana Pérez",
    leadCompany: "Acme",
    leadService: "web",
    receivedAt: new Date("2026-11-30T11:59:00.000Z"),
    recipientEmail: "member@example.com",
    claimedAt: NOW,
    ...overrides,
  };
}

function fakeDb(jobs: readonly ClaimedJob[], leaseHeld = () => true) {
  const finished: { job: ClaimedJob; result: JobOutcome }[] = [];
  const claim = vi.fn<DispatchDb["claim"]>(() => Promise.resolve(jobs));
  const db: DispatchDb = {
    claim,
    finish: (j, result) => {
      finished.push({ job: j, result });
      return Promise.resolve(leaseHeld());
    },
  };
  return { db, claim, finished };
}

const throwing = (code = "HTTP_500"): MailAdapter => ({
  send: () => Promise.reject(new MailError(code)),
});

const log = () => ({ info: vi.fn(), error: vi.fn() });

describe("dispatchAlerts — sending", () => {
  it("sends each claimed job once and marks it sent", async () => {
    const mail = createCaptureAdapter();
    const { db, claim, finished } = fakeDb([
      job(),
      job({
        jobId: "22222222-2222-4222-8222-222222222222",
        recipientEmail: "two@example.com",
      }),
    ]);
    const counts = await dispatchAlerts(
      { db, mail, appUrl: APP_URL, log: log() },
      { limit: 20, now: NOW },
    );
    expect(counts).toEqual({ sent: 2, retried: 0, failed: 0 });
    expect(claim).toHaveBeenCalledWith(20, NOW);
    expect(mail.sent.map((m) => m.to)).toEqual([
      "member@example.com",
      "two@example.com",
    ]);
    // One idempotency key per job, the same on every retry: the provider sends it at most once.
    expect(mail.sent.map((m) => m.idempotencyKey)).toEqual([
      "alert/11111111-1111-4111-8111-111111111111",
      "alert/22222222-2222-4222-8222-222222222222",
    ]);
    expect(finished.map((f) => f.result)).toEqual([
      { outcome: "sent" },
      { outcome: "sent" },
    ]);
  });

  it("puts the lead's name, company, service and link in the email (AC21)", async () => {
    const mail = createCaptureAdapter();
    const { db } = fakeDb([job()]);
    await dispatchAlerts(
      { db, mail, appUrl: APP_URL, log: log() },
      { now: NOW },
    );
    const [sent] = mail.sent;
    expect(sent?.subject).toBe("New lead: Ana Pérez (Acme)");
    expect(sent?.text).toContain("Service: Web");
    expect(sent?.text).toContain(
      `${APP_URL}/leads/0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910`,
    );
  });

  it("uses the default limit of 20 and leaves the clock to the database", async () => {
    const { db, claim } = fakeDb([]);
    await dispatchAlerts({
      db,
      mail: createCaptureAdapter(),
      appUrl: APP_URL,
      log: log(),
    });
    expect(claim.mock.calls[0]?.[0]).toBe(20);
    // No clock from this server: the database's own is used (one clock for jobs and claims).
    expect(claim.mock.calls[0]?.[1]).toBeUndefined();
  });

  it("returns zero counts when nothing is due", async () => {
    const { db } = fakeDb([]);
    await expect(
      dispatchAlerts(
        { db, mail: createCaptureAdapter(), appUrl: APP_URL, log: log() },
        { now: NOW },
      ),
    ).resolves.toEqual({ sent: 0, retried: 0, failed: 0 });
  });
});

describe("dispatchAlerts — failures are retried, then given up (AC22, AC29)", () => {
  it.each([
    [1, 1],
    [2, 2],
    [3, 5],
    [4, 10],
    [5, 30],
    [6, 60],
    [7, 60],
    [40, 60],
  ])(
    "after failed attempt %i the next try is %i minutes later",
    async (attempt, minutes) => {
      const { db, finished } = fakeDb([job({ attempt })]);
      const counts = await dispatchAlerts(
        { db, mail: throwing(), appUrl: APP_URL, log: log() },
        { now: NOW },
      );
      expect(counts).toEqual({ sent: 0, retried: 1, failed: 0 });
      expect(finished[0]?.result).toEqual({
        outcome: "retry",
        nextAttemptAt: new Date(NOW.getTime() + minutes * MIN),
        code: "HTTP_500",
      });
    },
  );

  it("keeps retrying just under 24 h after the first attempt", async () => {
    const { db, finished } = fakeDb([
      job({
        attempt: 30,
        firstAttemptAt: new Date(NOW.getTime() - GIVE_UP_AFTER_MS + 1),
      }),
    ]);
    await dispatchAlerts(
      { db, mail: throwing(), appUrl: APP_URL, log: log() },
      { now: NOW },
    );
    expect(finished[0]?.result.outcome).toBe("retry");
  });

  it("measures backoff and the 24 h give-up on the claim's clock, not this server's", async () => {
    const claimedAt = new Date("2026-12-01T12:00:00.000Z");
    const { db, finished } = fakeDb([
      job({ attempt: 1, firstAttemptAt: NOW, claimedAt }),
    ]);
    // No `now` given: this server's clock plays no part.
    await dispatchAlerts({ db, mail: throwing(), appUrl: APP_URL, log: log() });
    expect(finished[0]?.result).toEqual({
      outcome: "failed",
      code: "HTTP_500",
    });
  });

  it("logs a retry and a give-up by lead id and outcome only", async () => {
    const logger = log();
    const { db } = fakeDb([
      job(),
      job({
        jobId: "22222222-2222-4222-8222-222222222222",
        attempt: 30,
        firstAttemptAt: new Date(NOW.getTime() - GIVE_UP_AFTER_MS),
      }),
    ]);
    await dispatchAlerts(
      { db, mail: throwing(), appUrl: APP_URL, log: logger },
      { now: NOW },
    );
    expect(logger.info.mock.calls.map((call) => call[0])).toEqual([
      {
        leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
        outcome: "ALERT_RETRY",
      },
      {
        leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
        outcome: "ALERT_FAILED",
      },
    ]);
  });

  it("marks a job failed 24 h after its first attempt", async () => {
    const { db, finished } = fakeDb([
      job({
        attempt: 30,
        firstAttemptAt: new Date(NOW.getTime() - GIVE_UP_AFTER_MS),
      }),
    ]);
    const counts = await dispatchAlerts(
      { db, mail: throwing("TIMEOUT"), appUrl: APP_URL, log: log() },
      { now: NOW },
    );
    expect(counts).toEqual({ sent: 0, retried: 0, failed: 1 });
    expect(finished[0]?.result).toEqual({ outcome: "failed", code: "TIMEOUT" });
  });

  it("records SEND_FAILED for an error that is not a MailError", async () => {
    const { db, finished } = fakeDb([job()]);
    await dispatchAlerts(
      {
        db,
        mail: { send: () => Promise.reject(new Error("ana@x.com bounced")) },
        appUrl: APP_URL,
        log: log(),
      },
      { now: NOW },
    );
    expect(finished[0]?.result).toMatchObject({ code: "SEND_FAILED" });
  });

  it("one failing job does not stop the others", async () => {
    let calls = 0;
    const mail: MailAdapter = {
      send: () =>
        ++calls === 1
          ? Promise.reject(new MailError("HTTP_500"))
          : Promise.resolve(),
    };
    const { db } = fakeDb([
      job(),
      job({ jobId: "22222222-2222-4222-8222-222222222222" }),
    ]);
    await expect(
      dispatchAlerts({ db, mail, appUrl: APP_URL, log: log() }, { now: NOW }),
    ).resolves.toEqual({ sent: 1, retried: 1, failed: 0 });
  });
});

describe("dispatchAlerts — leases and logs", () => {
  it("does not count a job whose lease was lost", async () => {
    const { db } = fakeDb([job()], () => false);
    await expect(
      dispatchAlerts(
        { db, mail: createCaptureAdapter(), appUrl: APP_URL, log: log() },
        { now: NOW },
      ),
    ).resolves.toEqual({ sent: 0, retried: 0, failed: 0 });
  });

  it("logs the lead id and outcome only — never the recipient or the lead's details", async () => {
    const logger = log();
    const { db } = fakeDb([job()]);
    await dispatchAlerts(
      { db, mail: createCaptureAdapter(), appUrl: APP_URL, log: logger },
      { now: NOW },
    );
    expect(logger.info).toHaveBeenCalledWith({
      leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
      outcome: "ALERT_SENT",
    });
    const text = JSON.stringify(logger.info.mock.calls);
    expect(text).not.toContain("member@example.com");
    expect(text).not.toContain("Ana");
  });
});

describe("retryDelayMs", () => {
  it("follows the plan's schedule and stays at 60 minutes", () => {
    expect(BACKOFF_MINUTES).toEqual([1, 2, 5, 10, 30, 60]);
    expect(
      [0, 1, 2, 3, 4, 5, 6, 99].map((attempt) => retryDelayMs(attempt) / MIN),
    ).toEqual([1, 1, 2, 5, 10, 30, 60, 60]);
  });

  it("gives up after exactly 24 hours", () => {
    expect(GIVE_UP_AFTER_MS).toBe(24 * 60 * MIN);
  });
});
