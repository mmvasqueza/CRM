// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { IntakeDbError, type IntakeDb } from "./db";
import {
  MAX_BODY_BYTES,
  clientIp,
  createIntakeHandler,
  rateLimitKey,
  rateLimitSource,
  type IntakeDeps,
} from "./handler";

// T012 — the intake handler with fake edges, for the paths the real stack cannot produce on
// demand: a body that lies about its size, a body that grows past the cap, a database error.
// The end-to-end behaviour against the real database lives in src/app/api/leads/route.test.ts.

vi.mock("server-only", () => ({}));

const ORIGIN = "https://site.example";

const valid = {
  name: "Ana",
  company: "Acme",
  email: "ana@example.com",
  challenge: "Help",
  language: "es",
  consent: true,
  consentVersion: "v1",
  turnstileToken: "tok",
  website: "",
};

function setup(db: Partial<IntakeDb> = {}) {
  const submitEnquiry = vi.fn<IntakeDb["submitEnquiry"]>(() =>
    Promise.resolve({
      leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
      merged: false,
      alertRecipients: [],
    }),
  );
  const rateLimitHit = vi.fn<IntakeDb["rateLimitHit"]>(() =>
    Promise.resolve(true),
  );
  const log = { info: vi.fn(), error: vi.fn() };
  const onRecorded = vi.fn();
  const verifyTurnstile = vi.fn<IntakeDeps["verifyTurnstile"]>(() =>
    Promise.resolve(true),
  );
  const handler = createIntakeHandler({
    allowedOrigins: [ORIGIN],
    rateLimitSalt: "salt".repeat(8),
    db: { submitEnquiry, rateLimitHit, ...db },
    verifyTurnstile,
    log,
    onRecorded,
  });
  return {
    handler,
    submitEnquiry,
    rateLimitHit,
    log,
    onRecorded,
    verifyTurnstile,
  };
}

function streamOf(chunks: readonly Uint8Array[], onPull?: () => void) {
  let i = 0;
  // highWaterMark 0: nothing is pulled until someone actually reads the body.
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        onPull?.();
        const chunk = chunks[i++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

function request(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/leads", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body,
    // Node needs this for a stream body.
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}

describe("body size cap", () => {
  it("refuses a declared size over the cap without reading the body", async () => {
    const { handler, submitEnquiry } = setup();
    const pulled = vi.fn();
    const response = await handler.post(
      request(streamOf([new TextEncoder().encode("{}")], pulled), {
        "content-length": String(MAX_BODY_BYTES + 1),
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({
      code: "VALIDATION",
      fields: [],
    });
    expect(pulled).not.toHaveBeenCalled();
    expect(submitEnquiry).not.toHaveBeenCalled();
  });

  it("stops reading a body that grows past the cap without declaring its size", async () => {
    const { handler, submitEnquiry } = setup();
    const chunk = new Uint8Array(8 * 1024).fill(0x20);
    const chunks = Array.from({ length: 6 }, () => chunk);
    const pulled = vi.fn();
    const response = await handler.post(request(streamOf(chunks, pulled)));
    expect(response.status).toBe(400);
    expect((await response.json()).error.fields).toEqual([]);
    expect(pulled.mock.calls.length).toBeLessThan(chunks.length + 1);
    expect(submitEnquiry).not.toHaveBeenCalled();
  });

  it("accepts a declared size exactly at the cap", async () => {
    const { handler } = setup();
    const base = JSON.stringify({ ...valid, padding: "" });
    const padded = JSON.stringify({
      ...valid,
      padding: "x".repeat(MAX_BODY_BYTES - base.length),
    });
    const response = await handler.post(
      request(padded, { "content-length": String(MAX_BODY_BYTES) }),
    );
    expect(response.status).toBe(201);
  });

  it("refuses a valid form padded past the cap with an unknown key", async () => {
    const { handler, submitEnquiry } = setup();
    const padded = JSON.stringify({
      ...valid,
      padding: "x".repeat(MAX_BODY_BYTES),
    });
    const response = await handler.post(request(padded));
    expect(response.status).toBe(400);
    expect(submitEnquiry).not.toHaveBeenCalled();
  });

  it("accepts a body exactly at the cap", async () => {
    const { handler, submitEnquiry } = setup();
    const base = JSON.stringify({ ...valid, padding: "" });
    const padded = JSON.stringify({
      ...valid,
      padding: "x".repeat(MAX_BODY_BYTES - base.length),
    });
    expect(new TextEncoder().encode(padded).byteLength).toBe(MAX_BODY_BYTES);
    expect((await handler.post(request(padded))).status).toBe(201);
    expect(submitEnquiry).toHaveBeenCalledTimes(1);
  });
});

describe("a request without a body", () => {
  it("is a validation error with no field names", async () => {
    const { handler, submitEnquiry } = setup();
    const response = await handler.post(request(null));
    expect(response.status).toBe(400);
    expect((await response.json()).error.fields).toEqual([]);
    expect(submitEnquiry).not.toHaveBeenCalled();
  });
});

describe("headers on every answer", () => {
  it.each([
    ["201 accepted", {}, () => Promise.resolve(true), 201],
    ["400 validation", { name: "" }, () => Promise.resolve(true), 400],
    ["403 spam", { website: "x" }, () => Promise.resolve(true), 403],
    ["429 rate limited", {}, () => Promise.resolve(false), 429],
  ] as const)(
    "%s carries the CORS allow header, Vary: Origin and no-store",
    async (_label, overrides, limit, status) => {
      const { handler } = setup({ rateLimitHit: limit });
      const response = await handler.post(
        request(JSON.stringify({ ...valid, ...overrides })),
      );
      expect(response.status).toBe(status);
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("vary")).toBe("Origin");
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("the 429 says when to retry", async () => {
    const { handler } = setup({ rateLimitHit: () => Promise.resolve(false) });
    const response = await handler.post(request(JSON.stringify(valid)));
    expect(response.headers.get("retry-after")).toBe("600");
  });

  it("a refused origin gets no CORS header but still no-store", async () => {
    const { handler } = setup();
    const response = await handler.post(
      request(JSON.stringify(valid), { origin: "https://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("the preflight is cached for 10 minutes and varies by origin", () => {
    const { handler } = setup();
    const response = handler.options(
      new Request("http://localhost/api/leads", {
        method: "OPTIONS",
        headers: { origin: ORIGIN },
      }),
    );
    expect(response.headers.get("access-control-max-age")).toBe("600");
    expect(response.headers.get("vary")).toBe("Origin");
  });
});

describe("Turnstile", () => {
  it("is asked with the token and the client IP", async () => {
    const { handler, verifyTurnstile } = setup();
    await handler.post(
      request(JSON.stringify(valid), { "x-forwarded-for": "203.0.113.7" }),
    );
    expect(verifyTurnstile).toHaveBeenCalledWith("tok", "203.0.113.7");
  });

  it("is asked with the raw IPv6 address, not the rate-limit /64", async () => {
    const { handler, verifyTurnstile } = setup();
    await handler.post(
      request(JSON.stringify(valid), {
        "x-forwarded-for": "2001:db8:abcd:12::1",
      }),
    );
    expect(verifyTurnstile).toHaveBeenCalledWith("tok", "2001:db8:abcd:12::1");
  });

  it("a failed check still counted against the rate limit first", async () => {
    const { handler, rateLimitHit, verifyTurnstile } = setup();
    verifyTurnstile.mockResolvedValueOnce(false);
    expect((await handler.post(request(JSON.stringify(valid)))).status).toBe(
      403,
    );
    expect(rateLimitHit).toHaveBeenCalledTimes(1);
    expect(rateLimitHit.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      verifyTurnstile.mock.invocationCallOrder[0] ?? 0,
    );
  });
});

describe("check order (plan §3: Zod before the rate limit)", () => {
  it.each([
    ["a body that is not JSON", "{not json"],
    ["a body with a wrong field", JSON.stringify({ ...valid, email: "bad" })],
  ])("%s is refused without touching the rate limit", async (_l, raw) => {
    const { handler, rateLimitHit } = setup();
    expect((await handler.post(request(raw))).status).toBe(400);
    expect(rateLimitHit).not.toHaveBeenCalled();
  });

  it("a foreign origin is refused before the body is read or counted", async () => {
    const { handler, rateLimitHit } = setup();
    const response = await handler.post(
      request("{not json", { origin: "https://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(rateLimitHit).not.toHaveBeenCalled();
  });
});

describe("database errors", () => {
  it("answers a generic 500 and logs only the SQLSTATE", async () => {
    const { handler, log } = setup({
      submitEnquiry: () => Promise.reject(new IntakeDbError("40001")),
    });
    const response = await handler.post(request(JSON.stringify(valid)));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      data: null,
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again later.",
      },
    });
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "INTERNAL", code: "40001" }),
    );
  });

  it("answers 500 without a code when the failure is not the database's", async () => {
    const { handler, log } = setup({
      rateLimitHit: () => Promise.reject(new Error("socket hang up")),
    });
    expect((await handler.post(request(JSON.stringify(valid)))).status).toBe(
      500,
    );
    const entry = log.error.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(entry).not.toHaveProperty("code");
  });
});

describe("after a lead is recorded", () => {
  it("hands the result to onRecorded and says MERGED for a repeat", async () => {
    const result = {
      leadId: "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910",
      merged: true,
      alertRecipients: ["6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b"],
    };
    const { handler, onRecorded, log } = setup({
      submitEnquiry: () => Promise.resolve(result),
    });
    expect((await handler.post(request(JSON.stringify(valid)))).status).toBe(
      201,
    );
    expect(onRecorded).toHaveBeenCalledWith(result);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "MERGED", leadId: result.leadId }),
    );
  });

  it("still answers 201 when onRecorded throws, and logs it", async () => {
    const { handler, onRecorded, log } = setup();
    onRecorded.mockImplementation(() => {
      throw new Error("after() outside a request scope");
    });
    const response = await handler.post(request(JSON.stringify(valid)));
    expect(response.status).toBe(201);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "HOOK_FAILED" }),
    );
  });

  it("does not call onRecorded when nothing was recorded", async () => {
    const { handler, onRecorded } = setup();
    await handler.post(request(JSON.stringify({ ...valid, website: "x" })));
    expect(onRecorded).not.toHaveBeenCalled();
  });
});

describe("clientIp", () => {
  it("uses the first x-forwarded-for hop (the client, as Vercel sets it)", () => {
    expect(
      clientIp(new Headers({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" })),
    ).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip, then to unknown", () => {
    expect(clientIp(new Headers({ "x-real-ip": "203.0.113.9" }))).toBe(
      "203.0.113.9",
    );
    expect(clientIp(new Headers())).toBeNull();
    expect(clientIp(new Headers({ "x-forwarded-for": " , " }))).toBeNull();
  });
});

describe("rateLimitKey", () => {
  it("is a sha256 hex of IP + salt, never the IP itself", () => {
    const key = rateLimitKey("203.0.113.7", "salt");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("203.0.113.7");
    expect(key).toBe(rateLimitKey("203.0.113.7", "salt"));
  });

  it("differs per IP and per salt", () => {
    const base = rateLimitKey("203.0.113.7", "salt");
    expect(rateLimitKey("203.0.113.8", "salt")).not.toBe(base);
    expect(rateLimitKey("203.0.113.7", "pepper")).not.toBe(base);
  });

  it("groups requests without an IP under one key", () => {
    expect(rateLimitKey(null, "salt")).toBe(rateLimitKey(null, "salt"));
  });
});

describe("rateLimitSource", () => {
  it("keeps an IPv4 address as it is", () => {
    expect(rateLimitSource("203.0.113.7")).toBe("203.0.113.7");
  });

  it.each([
    ["2001:db8:abcd:12::1", "2001:db8:abcd:12::/64"],
    ["2001:DB8:ABCD:0012:ffff:1:2:3", "2001:db8:abcd:12::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
  ])("keys IPv6 %s on its /64 (%s)", (ip, source) => {
    expect(rateLimitSource(ip)).toBe(source);
  });

  it("puts every address of one /64 in the same bucket", () => {
    expect(rateLimitKey("2001:db8:abcd:12::1", "s")).toBe(
      rateLimitKey("2001:db8:abcd:12:9999:8888:7777:6666", "s"),
    );
    expect(rateLimitKey("2001:db8:abcd:12::1", "s")).not.toBe(
      rateLimitKey("2001:db8:abcd:13::1", "s"),
    );
  });

  it.each([
    "::ffff:203.0.113.7",
    "::FFFF:203.0.113.7",
    "::ffff:cb00:7107",
    "0:0:0:0:0:ffff:203.0.113.7",
  ])("treats IPv4-mapped %s as the IPv4 address", (ip) => {
    expect(rateLimitSource(ip)).toBe("203.0.113.7");
  });

  it.each([
    ["0:0:0:0:1:ffff:cb00:7107", "0:0:0:0::/64"],
    ["1::ffff:cb00:7107", "1:0:0:0::/64"],
    ["2001:db8::ffff:cb00:7107", "2001:db8:0:0::/64"],
  ])(
    "does not unwrap %s: ffff in the sixth hextet alone is not IPv4-mapped",
    (ip, source) => {
      expect(rateLimitSource(ip)).toBe(source);
    },
  );

  it("expands a dotted IPv4 tail into two hextets before taking the /64", () => {
    expect(rateLimitSource("1::2:3:4:5:1.2.3.4")).toBe("1:0:2:3::/64");
    expect(rateLimitSource("64:ff9b::203.0.113.7")).toBe("64:ff9b:0:0::/64");
  });

  it("drops a zone id", () => {
    expect(rateLimitSource("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });

  it("keys a missing IP as unknown and leaves other text as it is", () => {
    expect(rateLimitSource(null)).toBe("unknown");
    expect(rateLimitSource("not-an-ip")).toBe("not-an-ip");
  });
});
