// @vitest-environment node
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  appEnvForLocalSupabase,
  testAdminClient,
} from "../../../../../tests/support/local-supabase";
import { rateLimitKey } from "@/features/leads/intake/handler";

// T014 — POST /api/alerts/dispatch and the intake's after() hook, end to end against the real
// local Supabase (claim/finish functions, leases) with the capture mail adapter.

vi.mock("server-only", () => ({}));

const scheduled = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    scheduled.push(task);
  },
}));

const SECRET = `t014-dispatch-secret-${randomUUID()}`;
const ORIGIN = "https://site.example";
const DOMAIN = "t014.example.com";
const APP_URL = "https://crm.example.com";
const db = testAdminClient();
const realFetch = globalThis.fetch;

let memberId = "";
let memberEmail = "";
let ipCounter = 0;
const usedIps: string[] = [];
// One salt for the file, so its rate-limit rows can be found and deleted at the end.
const SALT = `t014-salt-${randomUUID()}`;

function intakeRequest(email: string): Request {
  ipCounter += 1;
  usedIps.push(`10.14.${(ipCounter >> 8) & 255}.${ipCounter & 255}`);
  return new Request("http://localhost/api/leads", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "x-forwarded-for": `10.14.${(ipCounter >> 8) & 255}.${ipCounter & 255}`,
    },
    body: JSON.stringify({
      name: "Ana Pérez",
      company: "Acme",
      email,
      phone: "+505 8888 0000",
      service: "web",
      challenge: "Private challenge text",
      language: "es",
      consent: true,
      consentVersion: "v1",
      turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
      website: "",
    }),
  });
}

function dispatchRequest(authorization?: string): Request {
  return new Request("http://localhost/api/alerts/dispatch", {
    method: "POST",
    headers: authorization ? { authorization } : {},
  });
}

async function submit(): Promise<string> {
  const { POST } = await import("../../leads/route");
  const email = `lead-${randomUUID()}@${DOMAIN}`;
  const response = await POST(intakeRequest(email));
  expect(response.status).toBe(201);
  const { data } = await db
    .from("leads")
    .select("id")
    .eq("email_normalized", email)
    .single();
  return String(data?.id);
}

async function jobsFor(leadId: string) {
  const { data, error } = await db
    .from("alert_jobs")
    .select("status, attempts, last_error_code, recipient_id")
    .eq("lead_id", leadId)
    // Only this test's member: a developer database may hold other members, who get jobs too.
    .eq("recipient_id", memberId);
  if (error) throw new Error(`test query failed: ${error.code}`);
  return data ?? [];
}

async function runScheduled(): Promise<void> {
  const tasks = scheduled.splice(0);
  for (const task of tasks) await task();
}

beforeAll(async () => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  memberEmail = `member-${randomUUID()}@${DOMAIN}`;
  const created = await db.auth.admin.createUser({
    email: memberEmail,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error("test setup failed: could not create the member user");
  }
  memberId = created.data.user.id;
  const { error } = await db
    .from("members")
    .insert({ user_id: memberId, email: memberEmail, role: "sales" });
  if (error) throw new Error(`test setup failed: ${error.code}`);
});

beforeEach(async () => {
  // Set per test, so one test pointing the app at a dead database cannot leak into the next.
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("INTAKE_ALLOWED_ORIGINS", ORIGIN);
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("RATE_LIMIT_SALT", SALT);
  vi.stubEnv("APP_URL", APP_URL);
  vi.stubEnv("ALERTS_DISPATCH_SECRET", SECRET);
  vi.stubEnv("MAIL_PROVIDER", "capture");
  scheduled.length = 0;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Jobs left pending by an earlier test must not be claimed by this one.
  await db.from("leads").delete().like("email_normalized", `%@${DOMAIN}`);
});

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = realFetch;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.from("leads").delete().like("email_normalized", `%@${DOMAIN}`);
  if (memberId) await db.auth.admin.deleteUser(memberId);
  const keys = usedIps.map((ip) => rateLimitKey(ip, SALT));
  for (let i = 0; i < keys.length; i += 40) {
    const rates = await db
      .from("intake_rate")
      .delete()
      .in("key_hash", keys.slice(i, i + 40));
    if (rates.error)
      throw new Error(`test cleanup failed: ${rates.error.code}`);
  }
});

describe("POST /api/alerts/dispatch — the bearer secret", () => {
  it.each([
    ["no Authorization header", undefined],
    ["a wrong secret", "Bearer wrong-secret-value-that-is-long-enough"],
    ["another scheme", `Basic ${SECRET}`],
    ["a lower-case scheme", `bearer ${SECRET}`],
    ["the secret with a suffix", `Bearer ${SECRET}x`],
  ])(
    "answers 401 with %s and sends nothing",
    async (_label, header) => {
      const leadId = await submit();
      const { POST } = await import("./route");
      const response = await POST(dispatchRequest(header));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        success: false,
        data: null,
        error: { code: "UNAUTHORIZED", message: "Not allowed." },
      });
      const [job] = await jobsFor(leadId);
      expect(job).toMatchObject({ status: "pending", attempts: 0 });
    },
    20_000,
  );

  it("answers 401 to an unknown caller even when the mail settings are missing", async () => {
    vi.stubEnv("MAIL_PROVIDER", "");
    vi.stubEnv("APP_URL", "");
    const { POST } = await import("./route");
    const response = await POST(dispatchRequest());
    expect(response.status).toBe(401);
  });

  it("answers 500 without naming anything when its settings are missing", async () => {
    vi.stubEnv("ALERTS_DISPATCH_SECRET", "");
    const { POST } = await import("./route");
    const response = await POST(dispatchRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("ALERTS_DISPATCH_SECRET");
  });
});

describe("POST /api/alerts/dispatch — the database is down", () => {
  it("answers a generic 500 and names nothing", async () => {
    // A port nothing listens on: the claim call fails like a lost database.
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:9");
    const { POST } = await import("./route");
    const response = await POST(dispatchRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      success: false,
      data: null,
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again later.",
      },
    });
    expect(text).not.toContain("127.0.0.1");
  }, 20_000);
});

describe("POST /api/alerts/dispatch — sending (AC21)", () => {
  it("sends the due alert to the member and reports the counts", async () => {
    const { capturedMail } = await import("@/features/email/alerts/run");
    const before = capturedMail().length;
    const leadId = await submit();
    const { POST } = await import("./route");

    const response = await POST(dispatchRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, error: null });

    // Only this test's member is asserted on: a developer database may hold other members,
    // whose due jobs the same run also sends (the counts then cover them too).
    const sent = capturedMail().slice(before);
    expect(body.data).toEqual({ sent: sent.length, retried: 0, failed: 0 });
    const mail = sent.filter((message) => message.to === memberEmail);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.to).toBe(memberEmail);
    expect(mail[0]?.text).toContain(`${APP_URL}/leads/${leadId}`);
    expect(mail[0]?.text).not.toContain("Private challenge text");
    expect(mail[0]?.text).not.toContain("8888");
    expect(await jobsFor(leadId)).toEqual([
      expect.objectContaining({ status: "sent", attempts: 1 }),
    ]);

    // Nothing left to send for this lead: a second call sends it nothing more (no double send).
    const again = await POST(dispatchRequest(`Bearer ${SECRET}`));
    expect(again.status).toBe(200);
    expect(
      capturedMail()
        .slice(before)
        .filter((message) => message.to === memberEmail),
    ).toHaveLength(1);
    expect(await jobsFor(leadId)).toEqual([
      expect.objectContaining({ status: "sent", attempts: 1 }),
    ]);
  }, 20_000);
});

describe("the intake's after() hook (AC21, AC22)", () => {
  it("schedules the dispatch after the response, then the alert goes out", async () => {
    const { capturedMail } = await import("@/features/email/alerts/run");
    const before = capturedMail().length;
    const leadId = await submit();

    // The 201 came back before anything was sent.
    expect(scheduled).toHaveLength(1);
    expect(capturedMail().slice(before)).toHaveLength(0);

    await runScheduled();
    expect(
      capturedMail()
        .slice(before)
        .filter((message) => message.to === memberEmail),
    ).toHaveLength(1);
    expect(await jobsFor(leadId)).toEqual([
      expect.objectContaining({ status: "sent" }),
    ]);
  }, 20_000);

  it("keeps the lead and answers 201 when the mail provider fails; the job waits for a retry", async () => {
    vi.stubEnv("MAIL_PROVIDER", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("MAIL_FROM", "CRM <alerts@example.com>");
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://api.resend.com")
        ? Promise.reject(new TypeError("fetch failed"))
        : realFetch(input, init),
    ) as typeof fetch;

    const leadId = await submit();
    await expect(runScheduled()).resolves.toBeUndefined();

    expect(await jobsFor(leadId)).toEqual([
      expect.objectContaining({
        status: "pending",
        attempts: 1,
        last_error_code: "NETWORK",
      }),
    ]);
  }, 20_000);

  it("sends nothing and never fails the intake when no mail provider is set", async () => {
    vi.stubEnv("MAIL_PROVIDER", "");
    const leadId = await submit();
    await expect(runScheduled()).resolves.toBeUndefined();
    expect(await jobsFor(leadId)).toEqual([
      expect.objectContaining({ status: "pending", attempts: 0 }),
    ]);
  }, 20_000);
});
