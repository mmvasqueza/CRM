// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { IntakeDbError, createIntakeDb, type RpcClient } from "./db";
import type { SubmitPayload } from "./schema";

// T012 — the intake's database adapter. The real functions are exercised by route.test.ts;
// here a fake client produces the replies the real database rarely gives (races, odd rows).

vi.mock("server-only", () => ({}));

type Reply = { data: unknown; error: { code?: string } | null };

function fake(...replies: Reply[]) {
  const rpc = vi.fn<RpcClient["rpc"]>(() =>
    Promise.resolve(
      replies.shift() ?? { data: null, error: { code: "XX000" } },
    ),
  );
  return { rpc, db: createIntakeDb({ rpc }) };
}

const payload = { email: "ana@x.com" } as unknown as SubmitPayload;
const ROW = {
  lead_id: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
  merged: false,
  alert_recipients: ["6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b"],
};

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IntakeDbError);
    return (error as IntakeDbError).code;
  }
  throw new Error("expected a rejection");
}

describe("submitEnquiry", () => {
  it("calls submit_enquiry with the payload as p and maps the row", async () => {
    const { rpc, db } = fake({ data: [ROW], error: null });
    await expect(db.submitEnquiry(payload)).resolves.toEqual({
      leadId: ROW.lead_id,
      merged: false,
      alertRecipients: ROW.alert_recipients,
    });
    expect(rpc).toHaveBeenCalledWith("submit_enquiry", { p: payload });
  });

  it("retries a serialization failure (40001) and succeeds", async () => {
    const { rpc, db } = fake(
      { data: null, error: { code: "40001" } },
      { data: [ROW], error: null },
    );
    await expect(db.submitEnquiry(payload)).resolves.toMatchObject({
      leadId: ROW.lead_id,
    });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("gives up after three serialization failures, keeping the code", async () => {
    const lost = { data: null, error: { code: "40001" } };
    const { rpc, db } = fake(lost, lost, lost, { data: [ROW], error: null });
    expect(await codeOf(db.submitEnquiry(payload))).toBe("40001");
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("does not retry any other error", async () => {
    const { rpc, db } = fake({ data: null, error: { code: "23514" } });
    expect(await codeOf(db.submitEnquiry(payload))).toBe("23514");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no code", {}],
    ["a message instead of a code", { code: "ana@x.com violates" }],
  ])("keeps only a SQLSTATE-shaped code (%s → UNKNOWN)", async (_l, error) => {
    const { db } = fake({ data: null, error });
    expect(await codeOf(db.submitEnquiry(payload))).toBe("UNKNOWN");
  });

  it.each([
    ["no rows", [], "NO_ROW"],
    ["not an array", ROW, "NO_ROW"],
    ["a null row", [null], "NO_ROW"],
    ["a non-string lead id", [{ ...ROW, lead_id: 1 }], "BAD_ROW"],
    ["a non-boolean merged", [{ ...ROW, merged: "false" }], "BAD_ROW"],
    ["recipients not a list", [{ ...ROW, alert_recipients: null }], "BAD_ROW"],
  ])("refuses a reply with %s", async (_label, data, code) => {
    const { db } = fake({ data, error: null });
    expect(await codeOf(db.submitEnquiry(payload))).toBe(code);
  });

  it("never puts the database message into the error", async () => {
    const { db } = fake({
      data: null,
      error: { code: "23505", message: "Key (email)=(ana@x.com) exists" } as {
        code: string;
      },
    });
    try {
      await db.submitEnquiry(payload);
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("ana@x.com");
    }
  });
});

describe("rateLimitHit", () => {
  it.each([true, false])(
    "returns the function's answer (%s)",
    async (allowed) => {
      const { rpc, db } = fake({ data: allowed, error: null });
      await expect(db.rateLimitHit("abc")).resolves.toBe(allowed);
      expect(rpc).toHaveBeenCalledWith("rate_limit_hit", { p_key_hash: "abc" });
    },
  );

  it("throws the code on an error", async () => {
    const { db } = fake({ data: null, error: { code: "42501" } });
    expect(await codeOf(db.rateLimitHit("abc"))).toBe("42501");
  });

  it("refuses an answer that is not a boolean (fails closed)", async () => {
    const { db } = fake({ data: "true", error: null });
    expect(await codeOf(db.rateLimitHit("abc"))).toBe("BAD_ROW");
  });
});
