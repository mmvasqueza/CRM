// @vitest-environment node
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestUser,
  removeTestData,
  signedInClient,
  signedInCookies,
  type TestUser,
} from "../../../../tests/support/auth";
import {
  appEnvForLocalSupabase,
  testAdminClient,
} from "../../../../tests/support/local-supabase";
import { formatWhen } from "@/features/leads/display";

// T023 — the alerts panel (AC22, AC29; decision #22), wired to the real local Supabase: an admin
// sees the pending and failed alert emails — lead, recipient, kind, attempts, next attempt and the
// error CODE (never raw text) — pending ones most overdue first, with those due for more than 10
// minutes flagged as stuck, then failed ones newest first; the totals cover every alert, not just
// the rows shown. A sales member gets the refusal and no alert data.

vi.mock("server-only", () => ({}));
vi.setConfig({ testTimeout: 30_000 });

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value === "") jar.delete(name);
      else jar.set(name, value);
    },
  }),
}));

const navigation = vi.hoisted(() => ({ redirectedTo: "", path: "/alerts" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    navigation.redirectedTo = to;
    throw new Error("NEXT_REDIRECT");
  },
  usePathname: () => navigation.path,
}));

const DOMAIN = "t023-alerts.example.com";
const MARKER = `al${randomUUID().slice(0, 8)}`;
const NOW = new Date();
const at = (minutes: number) =>
  new Date(NOW.getTime() + minutes * 60_000).toISOString();

let admin: TestUser;
let sales: TestUser;
const lead: Record<string, string> = {};
const job: Record<string, string> = {};

async function insertLead(key: string): Promise<string> {
  const { data, error } = await testAdminClient()
    .from("leads")
    .insert({
      email_normalized: `${randomUUID().slice(0, 8)}@${DOMAIN}`,
      name: `${key} ${MARKER}`,
      company: `${MARKER} Ltd`,
      language: "es",
      consent_at: NOW.toISOString(),
      consent_version: "v1",
    })
    .select("id")
    .single();
  if (error) throw new Error(`test setup failed: ${error.code}`);
  lead[key] = data.id as string;
  return data.id as string;
}

async function insertJobs(rows: Record<string, unknown>[]): Promise<string[]> {
  const { data, error } = await testAdminClient()
    .from("alert_jobs")
    .insert(
      rows.map((row) => ({
        recipient_id: admin.userId,
        kind: "new_lead",
        ...row,
      })),
    )
    .select("id");
  if (error) throw new Error(`test setup failed: ${error.code}`);
  return (data ?? []).map((row) => row.id as string);
}

async function pendingJob(
  key: string,
  dueInMinutes: number,
  extra: Record<string, unknown> = {},
): Promise<void> {
  [job[key]] = await insertJobs([
    {
      lead_id: await insertLead(key),
      status: "pending",
      attempts: 0,
      next_attempt_at: at(dueInMinutes),
      created_at: at(Math.min(dueInMinutes, -1)),
      ...extra,
    },
  ]);
}

/** Codes the panel must never print as written: they become OTHER. */
const RAW_CODES = [
  "smtp said <b>ana@example.com</b>",
  "timeout",
  "ab TIMEOUT",
  "5XX",
  `A${"B".repeat(64)}`,
];

beforeAll(async () => {
  admin = await createTestUser(DOMAIN, "admin");
  sales = await createTestUser(DOMAIN, "sales");
  await pendingJob("stuck", -30);
  await pendingJob("justStuck", -11);
  // Exactly 10 minutes overdue is not yet "more than 10 minutes".
  await insertJobs([]);
  [job.exactlyTen] = await insertJobs([
    {
      lead_id: await insertLead("exactlyTen"),
      status: "pending",
      next_attempt_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
      created_at: at(-10),
    },
  ]);
  await pendingJob("nearly", -9);
  await pendingJob("waiting", 4, {
    attempts: 1,
    last_error_code: "TIMEOUT",
    created_at: at(-1),
  });
  // Created long ago but being retried normally: its next try is ahead, so it is not stuck.
  await pendingJob("retried", 5, { attempts: 3, created_at: at(-30) });
  [job.failed] = await insertJobs([
    {
      lead_id: await insertLead("failed"),
      recipient_id: sales.userId,
      kind: "repeat_enquiry",
      status: "failed",
      attempts: 6,
      next_attempt_at: at(-60),
      last_error_code: "HTTP_503",
      created_at: at(-3),
    },
  ]);
  const codesLead = await insertLead("codes");
  const codeIds = await insertJobs(
    RAW_CODES.map((code, i) => ({
      lead_id: codesLead,
      status: "failed",
      attempts: 2,
      last_error_code: code,
      created_at: at(-4 - i),
    })),
  );
  codeIds.forEach((id, i) => (job[`code${i}`] = id));
  // Two failed alerts at the same moment: the order between them is fixed (id, descending).
  const tieLead = await insertLead("tie");
  const [tieA, tieB] = await insertJobs([
    { lead_id: tieLead, status: "failed", attempts: 6, created_at: at(-20) },
    { lead_id: tieLead, status: "failed", attempts: 6, created_at: at(-20) },
  ]);
  [job.tieFirst, job.tieSecond] = [tieA, tieB].sort().reverse();
}, 90_000);

beforeEach(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
  jar.clear();
  navigation.redirectedTo = "";
  navigation.path = "/alerts";
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await removeTestData(DOMAIN);
});

async function signInAs(user: TestUser): Promise<void> {
  for (const [name, value] of await signedInCookies(user.email)) {
    jar.set(name, value);
  }
}

async function renderAlerts(): Promise<string> {
  const { default: AlertsPage } =
    await import("../../../app/(crm)/alerts/page");
  return renderToStaticMarkup(await AlertsPage());
}

async function listAsAdmin() {
  const { listAlertJobs } = await import("./panel");
  return listAlertJobs(await signedInClient(admin.email), NOW);
}

/** An independent count of every pending/failed alert in the database (service role). */
async function expectedTotals(now: Date = NOW) {
  const { data, error } = await testAdminClient()
    .from("alert_jobs")
    .select("status, next_attempt_at")
    .in("status", ["pending", "failed"]);
  if (error) throw new Error(`test read failed: ${error.code}`);
  const cutoff = now.getTime() - 10 * 60_000;
  const stuck = (data ?? []).filter(
    (row) =>
      row.status === "pending" && Date.parse(row.next_attempt_at) < cutoff,
  ).length;
  const pending = (data ?? []).filter((row) => row.status === "pending").length;
  const failed = (data ?? []).filter((row) => row.status === "failed").length;
  return { pending: pending - stuck, stuck, failed };
}

/** The <tr> that holds this text. */
function rowWith(html: string, text: string): string {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(
    `<tr[^>]*>(?:(?!</tr>).)*${escaped}(?:(?!</tr>).)*</tr>`,
  ).exec(html)?.[0];
  if (!found) throw new Error(`no row with ${text}`);
  return found;
}

describe("listAlertJobs", () => {
  it("puts pending alerts first, most overdue first, then failed ones newest first", async () => {
    const { rows } = await listAsAdmin();
    const ours = rows.filter((row) => row.leadName.endsWith(MARKER));

    expect(ours.map((row) => row.id)).toEqual([
      job.stuck,
      job.justStuck,
      job.exactlyTen,
      job.nearly,
      job.waiting,
      job.retried,
      job.failed,
      ...RAW_CODES.map((_code, i) => job[`code${i}`]),
      job.tieFirst,
      job.tieSecond,
    ]);
    expect(ours.find((row) => row.id === job.failed)).toEqual({
      id: job.failed,
      leadId: lead.failed,
      leadName: `failed ${MARKER}`,
      recipient: sales.email,
      kind: "repeat_enquiry",
      state: "failed",
      attempts: 6,
      nextAttemptAt: expect.any(String),
      errorCode: "HTTP_503",
    });
  });

  it("calls a pending alert stuck only when it has been due for MORE than 10 minutes", async () => {
    const { rows } = await listAsAdmin();
    const state = (key: string) =>
      rows.find((row) => row.id === job[key])?.state;

    expect(state("stuck")).toBe("stuck");
    expect(state("justStuck")).toBe("stuck");
    expect(state("exactlyTen")).toBe("pending");
    expect(state("nearly")).toBe("pending");
    expect(state("waiting")).toBe("pending");
    expect(state("retried")).toBe("pending");
  });

  it("shows only CODE-shaped error codes; every other value becomes OTHER", async () => {
    const { rows } = await listAsAdmin();
    const code = (key: string) =>
      rows.find((row) => row.id === job[key])?.errorCode;

    RAW_CODES.forEach((_raw, i) => expect(code(`code${i}`)).toBe("OTHER"));
    expect(code("waiting")).toBe("TIMEOUT");
    expect(code("failed")).toBe("HTTP_503");
    expect(code("stuck")).toBeNull();
  });

  it("counts every pending, stuck and failed alert, not just the rows shown", async () => {
    const { totals } = await listAsAdmin();

    expect(totals).toEqual(await expectedTotals());
  });

  it("refuses a sales member before reading anything", async () => {
    const { listAlertJobs } = await import("./panel");
    const viewer = await signedInClient(sales.email);

    await expect(listAlertJobs(viewer, NOW)).rejects.toThrow("FORBIDDEN");
  });
});

describe("/alerts", () => {
  it("is titled Alerts", async () => {
    const { metadata } = await import("../../../app/(crm)/alerts/page");

    expect(metadata.title).toBe("Alerts — CRM");
  });

  it("shows an admin each alert's lead link, recipient, kind, state, attempts, next attempt and code", async () => {
    await signInAs(admin);

    const html = await renderAlerts();

    const failed = rowWith(html, `failed ${MARKER}`);
    expect(failed).toContain(`href="/leads/${lead.failed}"`);
    expect(failed).toContain(sales.email);
    expect(failed).toContain(">Repeat enquiry</td>");
    expect(failed).toMatch(/>Failed<\/span>/);
    expect(failed).toContain(">6</td>");
    expect(failed).toContain(">—</td>");
    expect(failed).toContain(">HTTP_503</td>");

    const waiting = rowWith(html, `waiting ${MARKER}`);
    expect(waiting).toContain(`href="/leads/${lead.waiting}"`);
    expect(waiting).toContain(">New lead</td>");
    expect(waiting).toMatch(/>Pending<\/span>/);
    expect(waiting).toContain(">1</td>");
    expect(waiting).toContain(`>${formatWhen(at(4))}</td>`);
    expect(waiting).toContain(">TIMEOUT</td>");

    expect(rowWith(html, `stuck ${MARKER}`)).toMatch(/>Stuck<\/span>/);
  });

  it("states the totals over every alert and how many rows are shown", async () => {
    await signInAs(admin);

    const html = await renderAlerts();
    // The page reads the real clock, a moment after NOW: count as of just after the render.
    const totals = await expectedTotals(new Date());
    const all = totals.pending + totals.stuck + totals.failed;

    expect(html).toContain(
      `${totals.pending} pending · ${totals.stuck} stuck · ${totals.failed} failed`,
    );
    expect(html).toContain(`Showing ${Math.min(all, 100)} of ${all}`);
  });

  it("never prints a raw error text", async () => {
    await signInAs(admin);

    const html = await renderAlerts();

    for (const raw of [
      "smtp said",
      "ana@example.com",
      "timeout<",
      "ab TIMEOUT",
      "5XX",
      "ABBB",
    ]) {
      expect(html).not.toContain(raw);
    }
  });

  it("tells a sales member only admins can see alerts, as an alert, and shows no alert data", async () => {
    await signInAs(sales);

    const html = await renderAlerts();

    expect(html).toMatch(
      /<section[^>]*role="alert"[^>]*><h1[^>]*>Only an admin can see alerts\.<\/h1>/,
    );
    expect(html).not.toContain(MARKER);
  });

  it("sends a request without a session to /login", async () => {
    await expect(renderAlerts()).rejects.toThrow("NEXT_REDIRECT");
    expect(navigation.redirectedTo).toBe("/login");
  });
});

describe("AlertsPanel", () => {
  it("says so when nothing is pending or failed", async () => {
    const { AlertsPanel } = await import("./AlertsPanel");

    const html = renderToStaticMarkup(
      <AlertsPanel rows={[]} totals={{ pending: 0, stuck: 0, failed: 0 }} />,
    );

    expect(html).toContain("No pending or failed alerts.");
    expect(html).toContain("0 pending · 0 stuck · 0 failed");
    expect(html).not.toContain("<table");
  });

  it("never claims nothing is pending when the counts say otherwise (the list changed while loading)", async () => {
    const { AlertsPanel } = await import("./AlertsPanel");

    const html = renderToStaticMarkup(
      <AlertsPanel rows={[]} totals={{ pending: 1, stuck: 0, failed: 0 }} />,
    );

    expect(html).not.toContain("No pending or failed alerts.");
    expect(html).toContain("The alerts changed while this page loaded.");
  });
});

describe("the CRM navigation", () => {
  async function renderNav(isAdmin: boolean): Promise<string> {
    const { CrmNav } = await import("../../../app/(crm)/CrmNav");
    return renderToStaticMarkup(<CrmNav isAdmin={isAdmin} />);
  }

  it("offers Alerts to admins and marks it on /alerts", async () => {
    const html = await renderNav(true);

    expect(html).toMatch(
      /<a(?=[^>]*href="\/alerts")(?=[^>]*aria-current="page")[^>]*>Alerts<\/a>/,
    );
  });

  it("offers no Alerts link to sales", async () => {
    expect(await renderNav(false)).not.toContain("/alerts");
  });
});

// Last: it fills the table past one page, which the tests above must not see.
describe("a long list", () => {
  beforeAll(async () => {
    const bulkLead = await insertLead("bulk");
    await insertJobs(
      Array.from({ length: 101 }, () => ({
        lead_id: bulkLead,
        status: "failed",
        attempts: 6,
        created_at: at(0),
      })),
    );
  }, 60_000);

  it("keeps stuck alerts on the page even behind 100+ newer failures, and says the list is cut", async () => {
    const { rows, totals } = await listAsAdmin();
    await signInAs(admin);
    const html = await renderAlerts();

    expect(rows).toHaveLength(100);
    expect(rows.map((row) => row.id)).toContain(job.stuck);
    expect(totals.failed).toBeGreaterThanOrEqual(101 + RAW_CODES.length + 3);
    const all = totals.pending + totals.stuck + totals.failed;
    expect(html).toContain(`Showing 100 of ${all}`);
  });
});
