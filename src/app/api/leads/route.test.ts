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
} from "../../../../tests/support/local-supabase";
import { rateLimitKey } from "@/features/leads/intake/handler";

// T012 — POST /api/leads end to end against the real local Supabase (plan §5: Postgres, the
// Zod schema and the check order are never mocked). Turnstile uses Cloudflare's test secrets.

vi.mock("server-only", () => ({}));

// after() needs a live Next.js request; here it records the scheduled work instead, so a test can
// check that the response never waits for it and run it when it wants (T014).
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    scheduled.push(task);
  },
}));

const ORIGIN = "https://site.example";
const ALWAYS_PASS = "1x0000000000000000000000000000000AA";
const ALWAYS_FAIL = "2x0000000000000000000000000000000AA";
// A fresh salt per run: rate-limit rows left by an earlier run (they live 10 minutes) can never
// collide with this run's sources.
const SALT = `t012-test-salt-${randomUUID()}`;
const DOMAIN = "t012.example.com";
const LIVE = 20_000;

const db = testAdminClient();
const logged: string[] = [];

// Each call returns a new address (no two tests share a rate-limit source).
let ipCounter = 0;
const usedIps: string[] = [];
function freshIp(): string {
  ipCounter += 1;
  usedIps.push(
    `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`,
  );
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    name: "Ana Pérez",
    company: "Acme Nicaragua",
    email: `ana-${randomUUID()}@${DOMAIN}`,
    phone: "+505 8888 0000",
    companySize: "pequena",
    service: "web",
    challenge: "We need a new website before March.",
    language: "es",
    consent: true,
    consentVersion: "v1",
    turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
    website: "",
    ...overrides,
  };
}

function post(
  payload: unknown,
  {
    origin = ORIGIN,
    ip = freshIp(),
  }: { origin?: string | null; ip?: string } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": ip,
  };
  if (origin !== null) headers.origin = origin;
  return new Request("http://localhost/api/leads", {
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

async function call(request: Request): Promise<Response> {
  const { POST } = await import("./route");
  return POST(request);
}

interface LeadRow {
  readonly [column: string]: unknown;
  readonly enquiries: readonly Record<string, unknown>[];
}

async function leadsFor(email: string): Promise<LeadRow[]> {
  const { data, error } = await db
    .from("leads")
    .select("*, enquiries(*)")
    .eq("email_normalized", email.trim().toLowerCase());
  if (error) throw new Error(`test query failed: ${error.code}`);
  return (data ?? []) as LeadRow[];
}

beforeAll(() => {
  for (const [name, value] of Object.entries(appEnvForLocalSupabase())) {
    vi.stubEnv(name, value);
  }
});

beforeEach(() => {
  vi.stubEnv("INTAKE_ALLOWED_ORIGINS", ORIGIN);
  vi.stubEnv("TURNSTILE_SECRET_KEY", ALWAYS_PASS);
  vi.stubEnv("RATE_LIMIT_SALT", SALT);
  logged.length = 0;
  scheduled.length = 0;
  const keep = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "info").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  const { error } = await db
    .from("leads")
    .delete()
    .like("email_normalized", `%@${DOMAIN}`);
  if (error) throw new Error(`test cleanup failed: ${error.code}`);
  // The rate-limit rows this run created (other suites on the same stack read that table).
  // In batches: one long key list would overflow the request URL.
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

describe("POST /api/leads — accepted (AC1)", () => {
  it(
    "records a New, unassigned lead with every field, the language and the consent time",
    async () => {
      const sent = body();
      const before = Date.now();
      const response = await call(post(sent));

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        success: true,
        data: null,
        error: null,
      });
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);

      const leads = await leadsFor(sent.email);
      expect(leads).toHaveLength(1);
      const lead = leads[0];
      expect(lead).toMatchObject({
        status: "new",
        owner_id: null,
        name: "Ana Pérez",
        company: "Acme Nicaragua",
        phone: "+505 8888 0000",
        company_size: "pequena",
        service: "web",
        language: "es",
        consent_version: "v1",
      });
      const consentAt = Date.parse(String(lead?.consent_at));
      expect(consentAt).toBeGreaterThanOrEqual(before - 1000);
      expect(consentAt).toBeLessThanOrEqual(Date.now() + 1000);
      expect(lead?.enquiries).toHaveLength(1);
      expect(lead?.enquiries[0]).toMatchObject({
        channel: "website",
        challenge: "We need a new website before March.",
        consent_version: "v1",
      });
    },
    LIVE,
  );

  it(
    "stores empty optional fields as null",
    async () => {
      const sent = body({ phone: "", companySize: "", service: "" });
      expect((await call(post(sent))).status).toBe(201);
      const [lead] = await leadsFor(sent.email);
      expect(lead).toMatchObject({
        phone: null,
        company_size: null,
        service: null,
      });
    },
    LIVE,
  );
});

describe("POST /api/leads — refused input creates no lead (AC2, AC2b)", () => {
  it("answers 400 with the names of the wrong fields", async () => {
    const sent = body({ name: "", email: "not-an-email" });
    const response = await call(post(sent));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      data: null,
      error: {
        code: "VALIDATION",
        message: "Some fields are missing or invalid.",
        fields: ["name", "email"],
      },
    });
    // The website reads the field list cross-origin: the allow header must be there.
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("refuses a submission without consent and stores nothing", async () => {
    const sent = body({ consent: false });
    const response = await call(post(sent));
    expect(response.status).toBe(400);
    expect((await response.json()).error.fields).toEqual(["consent"]);
    expect(await leadsFor(sent.email)).toHaveLength(0);
  });

  it.each([
    ["a body that is not JSON", "{not json"],
    ["a JSON array", "[1,2]"],
    ["an empty body", ""],
  ])("answers 400 without field names for %s", async (_label, raw) => {
    const response = await call(post(raw));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({
      code: "VALIDATION",
      fields: [],
    });
  });

  it("refuses a body over the size limit and stores nothing", async () => {
    // Valid fields padded with a key the schema drops: only the size cap can refuse it.
    const sent = body({ padding: "x".repeat(40_000) });
    const response = await call(post(sent));
    expect(response.status).toBe(400);
    expect((await response.json()).error.fields).toEqual([]);
    expect(await leadsFor(sent.email)).toHaveLength(0);
  });
});

describe("POST /api/leads — spam is refused like a generic failure (AC3)", () => {
  const refused = {
    success: false,
    data: null,
    error: {
      code: "FORBIDDEN",
      message: "We could not process this request.",
    },
  };

  it("refuses a filled honeypot and stores nothing", async () => {
    const sent = body({ website: "https://spam.example" });
    const response = await call(post(sent));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(refused);
    expect(await leadsFor(sent.email)).toHaveLength(0);
  });

  it(
    "refuses a failed Turnstile challenge with the same body and stores nothing",
    async () => {
      vi.stubEnv("TURNSTILE_SECRET_KEY", ALWAYS_FAIL);
      const sent = body();
      const response = await call(post(sent));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(refused);
      expect(await leadsFor(sent.email)).toHaveLength(0);
    },
    LIVE,
  );

  it("refuses a missing Turnstile token and stores nothing", async () => {
    const sent = body({ turnstileToken: undefined });
    const response = await call(post(sent));
    expect(response.status).toBe(403);
    expect(await leadsFor(sent.email)).toHaveLength(0);
  });
});

describe("POST /api/leads — rate limit (AC4)", () => {
  it(
    "refuses the 6th submission from one source in the window and stores nothing",
    async () => {
      const ip = freshIp();
      for (let i = 0; i < 5; i++) {
        expect((await call(post(body(), { ip }))).status).toBe(201);
      }
      const sixth = body();
      const response = await call(post(sixth, { ip }));
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("600");
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: "RATE_LIMITED" },
      });
      expect(await leadsFor(sixth.email)).toHaveLength(0);
    },
    LIVE * 3,
  );

  it("counts honeypot hits against the limit too", async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      await call(post(body({ website: "spam" }), { ip }));
    }
    const real = body();
    expect((await call(post(real, { ip }))).status).toBe(429);
    expect(await leadsFor(real.email)).toHaveLength(0);
  });

  it(
    "counts failed Turnstile checks against the limit too",
    async () => {
      const ip = freshIp();
      vi.stubEnv("TURNSTILE_SECRET_KEY", ALWAYS_FAIL);
      for (let i = 0; i < 5; i++) {
        expect((await call(post(body(), { ip }))).status).toBe(403);
      }
      vi.stubEnv("TURNSTILE_SECRET_KEY", ALWAYS_PASS);
      const real = body();
      expect((await call(post(real, { ip }))).status).toBe(429);
      expect(await leadsFor(real.email)).toHaveLength(0);
    },
    LIVE * 3,
  );

  it(
    "keeps sources apart: another IP is not limited",
    async () => {
      const ip = freshIp();
      for (let i = 0; i < 5; i++) {
        await call(post(body({ website: "spam" }), { ip }));
      }
      expect((await call(post(body()))).status).toBe(201);
    },
    LIVE,
  );
});

describe("POST /api/leads — origin (AC5)", () => {
  it.each([
    ["a foreign origin", "https://evil.example"],
    ["no origin", null],
    ["a look-alike origin", "https://site.example.evil.example"],
  ])(
    "refuses %s with 403, no CORS allow header and no lead",
    async (_label, origin) => {
      const sent = body();
      const response = await call(post(sent, { origin }));
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(await leadsFor(sent.email)).toHaveLength(0);
    },
  );

  it("answers the website's preflight with the allow headers", async () => {
    const { OPTIONS } = await import("./route");
    const response = OPTIONS(
      new Request("http://localhost/api/leads", {
        method: "OPTIONS",
        headers: { origin: ORIGIN, "access-control-request-method": "POST" },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(response.headers.get("access-control-allow-methods")).toContain(
      "POST",
    );
    expect(response.headers.get("access-control-allow-headers")).toContain(
      "content-type",
    );
  });

  it("refuses another origin's preflight without an allow header", async () => {
    const { OPTIONS } = await import("./route");
    const response = OPTIONS(
      new Request("http://localhost/api/leads", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("POST /api/leads — repeat enquiry (AC6)", () => {
  it(
    "merges the same email, typed differently, into one lead with both enquiries",
    async () => {
      const first = body();
      expect((await call(post(first))).status).toBe(201);
      const again = body({
        email: `  ${first.email.toUpperCase()} `,
        challenge: "Second message.",
      });
      expect((await call(post(again))).status).toBe(201);

      const leads = await leadsFor(first.email);
      expect(leads).toHaveLength(1);
      const challenges = (leads[0]?.enquiries ?? [])
        .map((enquiry) => String(enquiry.challenge))
        .sort();
      expect(challenges).toEqual([
        "Second message.",
        "We need a new website before March.",
      ]);
      // Each enquiry keeps its own received time (AC6: "both messages with their times").
      const times = (leads[0]?.enquiries ?? []).map((enquiry) =>
        Date.parse(String(enquiry.submitted_at)),
      );
      expect(times.every((time) => Number.isFinite(time))).toBe(true);
      expect(new Set(times).size).toBe(2);
    },
    LIVE * 2,
  );
});

describe("POST /api/leads — logs carry no personal data (AC18)", () => {
  it(
    "logs one outcome per request and none of the submitted values",
    async () => {
      const ip = freshIp();
      const sent = body({
        name: "Zelda Unique-Name",
        company: "Unique Company SA",
        phone: "+505 7777 1234",
        challenge: "A very unique challenge text",
      });
      await call(post(sent, { ip }));
      await call(post({ ...sent, email: "bad" }, { ip }));
      await call(post({ ...sent, website: "spam" }, { ip }));

      expect(logged).toHaveLength(3);
      const text = logged.join("\n");
      for (const value of [
        "Zelda",
        "Unique Company",
        "7777 1234",
        "unique challenge",
        sent.email,
        ip,
      ]) {
        expect(text).not.toContain(value);
      }
      const entries = logged.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(entries.map((entry) => entry.outcome)).toEqual([
        "CREATED",
        "VALIDATION",
        "SPAM_HONEYPOT",
      ]);
      expect(entries[0]).toMatchObject({
        level: "info",
        leadId: expect.any(String),
        requestId: expect.any(String),
        ms: expect.any(Number),
      });
    },
    LIVE,
  );
});

describe("POST /api/leads — settings", () => {
  it("answers a generic 500 when a setting is missing, naming nothing", async () => {
    vi.stubEnv("RATE_LIMIT_SALT", "");
    const response = await call(post(body()));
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
    expect(text).not.toContain("RATE_LIMIT_SALT");
    expect(logged.map((line) => JSON.parse(line))).toEqual([
      { level: "error", outcome: "MISCONFIGURED" },
    ]);
  });

  it("answers the preflight with a generic 500 when a setting is missing", async () => {
    vi.stubEnv("INTAKE_ALLOWED_ORIGINS", "");
    const { OPTIONS } = await import("./route");
    const response = OPTIONS(
      new Request("http://localhost/api/leads", {
        method: "OPTIONS",
        headers: { origin: ORIGIN },
      }),
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});
