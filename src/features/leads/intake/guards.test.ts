// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  TURNSTILE_VERIFY_URL,
  isAllowedOrigin,
  parseAllowedOrigins,
  verifyTurnstile,
} from "./guards";

// T011 — two intake guards (AC3, AC5): the Turnstile challenge is verified with Cloudflare, and
// only the website's own origin may submit. Both fail closed: any doubt means "refuse".

// Cloudflare's published test secrets: the first always passes, the second always fails.
// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const ALWAYS_PASS = "1x0000000000000000000000000000000AA";
const ALWAYS_FAIL = "2x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

type Fetch = typeof fetch;

const fakeFetch = (respond: () => Promise<Response>) =>
  vi.fn<Fetch>(() => respond());

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

describe("verifyTurnstile — against Cloudflare with its test secrets", () => {
  // Real network calls: this is the done-check. TURNSTILE_OFFLINE=1 skips them on a machine
  // without internet; CI runs them.
  const live = process.env.TURNSTILE_OFFLINE === "1" ? it.skip : it;

  live(
    "passes with the always-pass secret",
    async () => {
      await expect(
        verifyTurnstile(DUMMY_TOKEN, "203.0.113.7", { secret: ALWAYS_PASS }),
      ).resolves.toBe(true);
    },
    15_000,
  );

  live(
    "fails with the always-fail secret — Cloudflare itself answers success: false",
    async () => {
      // Records Cloudflare's real reply, so a network failure (which also yields false)
      // cannot make this test pass.
      const replies: unknown[] = [];
      const recording: typeof fetch = async (input, init) => {
        const response = await fetch(input, init);
        replies.push(await response.clone().json());
        return response;
      };
      await expect(
        verifyTurnstile(DUMMY_TOKEN, "203.0.113.7", {
          secret: ALWAYS_FAIL,
          fetch: recording,
        }),
      ).resolves.toBe(false);
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ success: false });
    },
    15_000,
  );
});

describe("verifyTurnstile — request and failure handling", () => {
  it("posts the secret, the token and the client IP as a form to siteverify", async () => {
    const fetchFn = fakeFetch(() => json({ success: true }));
    await expect(
      verifyTurnstile("tok", "203.0.113.7", {
        secret: "s3cret",
        fetch: fetchFn,
      }),
    ).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    expect(init?.method).toBe("POST");
    const body = init?.body as URLSearchParams;
    expect(body.get("secret")).toBe("s3cret");
    expect(body.get("response")).toBe("tok");
    expect(body.get("remoteip")).toBe("203.0.113.7");
  });

  it("omits remoteip when the client IP is unknown", async () => {
    const fetchFn = fakeFetch(() => json({ success: true }));
    await verifyTurnstile("tok", null, { secret: "s", fetch: fetchFn });
    const body = fetchFn.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.has("remoteip")).toBe(false);
  });

  it("refuses an empty token without calling Cloudflare", async () => {
    const fetchFn = fakeFetch(() => json({ success: true }));
    await expect(
      verifyTurnstile("", "203.0.113.7", { secret: "s", fetch: fetchFn }),
    ).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses when the secret is blank, without calling Cloudflare", async () => {
    const fetchFn = fakeFetch(() => json({ success: true }));
    await expect(
      verifyTurnstile("tok", null, { secret: " ", fetch: fetchFn }),
    ).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ["success false", () => json({ success: false, "error-codes": ["x"] })],
    ["success missing", () => json({})],
    ["success as a string", () => json({ success: "true" })],
    ["a 500 even with success true", () => json({ success: true }, 500)],
    ["a body that is not JSON", () => Promise.resolve(new Response("<html>"))],
    ["a JSON null body", () => json(null)],
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
  ])("refuses on %s (fail closed)", async (_label, respond) => {
    await expect(
      verifyTurnstile("tok", null, { secret: "s", fetch: fakeFetch(respond) }),
    ).resolves.toBe(false);
  });

  it("refuses when Cloudflare does not answer in time", async () => {
    const hanging = vi.fn<Fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const started = Date.now();
    await expect(
      verifyTurnstile("tok", null, {
        secret: "s",
        fetch: hanging,
        timeoutMs: 50,
      }),
    ).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("isAllowedOrigin (AC5)", () => {
  const allowed = parseAllowedOrigins(
    "https://digital-system-pros.vercel.app, http://localhost:5173",
  );

  it.each(["https://digital-system-pros.vercel.app", "http://localhost:5173"])(
    "allows the configured origin %s",
    (origin) => {
      expect(isAllowedOrigin(origin, allowed)).toBe(true);
    },
  );

  it.each([
    null,
    "",
    "null",
    "https://evil.example",
    "http://digital-system-pros.vercel.app",
    "https://digital-system-pros.vercel.app.evil.example",
    "https://evil-digital-system-pros.vercel.app",
    "https://digital-system-pros.vercel.app:8443",
    "https://digital-system-pros.vercel.app/contact",
    "https://DIGITAL-SYSTEM-PROS.vercel.app",
    " https://digital-system-pros.vercel.app",
    "http://localhost:5174",
    "not a url",
  ])("refuses %j", (origin) => {
    expect(isAllowedOrigin(origin, allowed)).toBe(false);
  });

  it("refuses everything when no origin is configured", () => {
    expect(isAllowedOrigin("https://digital-system-pros.vercel.app", [])).toBe(
      false,
    );
  });
});

describe("parseAllowedOrigins", () => {
  it("reads a comma-separated list, trimming spaces and dropping empties", () => {
    expect(
      parseAllowedOrigins(" https://a.example ,, http://localhost:5173 "),
    ).toEqual(["https://a.example", "http://localhost:5173"]);
  });

  it.each([
    "https://a.example/",
    "https://a.example/path",
    "ftp://a.example",
    "a.example",
    "*",
    "https://*.example",
    "https://user@a.example",
    "https://A.example",
    "https://a.example:443",
  ])("throws on %j — each entry must be an exact http(s) origin", (entry) => {
    expect(() => parseAllowedOrigins(entry)).toThrow(/INTAKE_ALLOWED_ORIGINS/);
  });

  it("never echoes the bad value in the error", () => {
    let message = "";
    try {
      parseAllowedOrigins("https://secret.example/x");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/INTAKE_ALLOWED_ORIGINS/);
    expect(message).not.toContain("secret");
  });

  it("throws when the list is empty or missing", () => {
    expect(() => parseAllowedOrigins(" , ")).toThrow(/INTAKE_ALLOWED_ORIGINS/);
    expect(() => parseAllowedOrigins(undefined)).toThrow(
      /INTAKE_ALLOWED_ORIGINS/,
    );
  });
});
