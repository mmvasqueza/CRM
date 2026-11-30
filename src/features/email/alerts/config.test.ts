// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { afterEach } from "vitest";
import { parseAlertsConfig, readDispatchSecret } from "./config";

// T014 — the alert sender's settings. Mail goes out only when MAIL_PROVIDER says so (decision
// queue #20: a test stack must never send real email). Errors name the variable, never its value.

vi.mock("server-only", () => ({}));

const SECRET = "d".repeat(32);
const capture = {
  APP_URL: "https://crm.example.com",
  ALERTS_DISPATCH_SECRET: SECRET,
  MAIL_PROVIDER: "capture",
};
const resend = {
  ...capture,
  MAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_live_key",
  MAIL_FROM: "CRM <alerts@example.com>",
};

function messageOf(source: Record<string, string | undefined>): string {
  try {
    parseAlertsConfig(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected the settings to be refused");
}

describe("parseAlertsConfig", () => {
  it("reads the capture settings, trimming spaces", () => {
    expect(
      parseAlertsConfig({ ...capture, APP_URL: " https://crm.example.com " }),
    ).toEqual({
      appUrl: "https://crm.example.com",
      dispatchSecret: SECRET,
      mail: { provider: "capture" },
    });
  });

  it("reads the Resend settings", () => {
    expect(parseAlertsConfig(resend)).toEqual({
      appUrl: "https://crm.example.com",
      dispatchSecret: SECRET,
      mail: {
        provider: "resend",
        apiKey: "re_live_key",
        from: "CRM <alerts@example.com>",
      },
    });
  });

  it.each([
    ["APP_URL", undefined],
    ["APP_URL", "crm.example.com"],
    ["APP_URL", "javascript:alert(1)"],
    ["ALERTS_DISPATCH_SECRET", undefined],
    ["ALERTS_DISPATCH_SECRET", "d".repeat(31)],
    ["MAIL_PROVIDER", undefined],
    ["MAIL_PROVIDER", "smtp"],
  ])("throws naming %s when it is %j", (name, value) => {
    expect(messageOf({ ...capture, [name]: value })).toContain(name);
  });

  it.each([
    ["RESEND_API_KEY", undefined],
    ["RESEND_API_KEY", "not-a-resend-key"],
    ["MAIL_FROM", undefined],
    ["MAIL_FROM", "  "],
  ])("with Resend, throws naming %s when it is %j", (name, value) => {
    expect(messageOf({ ...resend, [name]: value })).toContain(name);
  });

  it("refuses the capture mailbox in production (alerts would be marked sent, mailing nobody)", () => {
    expect(messageOf({ ...capture, VERCEL_ENV: "production" })).toContain(
      "MAIL_PROVIDER",
    );
  });

  it.each(["preview", "development", undefined])(
    "allows the capture mailbox when VERCEL_ENV is %j",
    (env) => {
      expect(
        parseAlertsConfig({ ...capture, VERCEL_ENV: env }).mail.provider,
      ).toBe("capture");
    },
  );

  it("allows Resend in production", () => {
    expect(
      parseAlertsConfig({ ...resend, VERCEL_ENV: "production" }).mail.provider,
    ).toBe("resend");
  });

  it("never echoes a value in the error", () => {
    const message = messageOf({
      ...resend,
      ALERTS_DISPATCH_SECRET: "short-secret-value",
      RESEND_API_KEY: "leaky-key-value",
    });
    expect(message).not.toContain("short-secret-value");
    expect(message).not.toContain("leaky-key-value");
  });
});

describe("readDispatchSecret", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads only the dispatch secret, trimmed", () => {
    vi.stubEnv("ALERTS_DISPATCH_SECRET", `  ${SECRET}  `);
    vi.stubEnv("MAIL_PROVIDER", "");
    expect(readDispatchSecret()).toBe(SECRET);
  });

  it.each(["", "d".repeat(31)])("throws naming it when it is %j", (value) => {
    vi.stubEnv("ALERTS_DISPATCH_SECRET", value);
    expect(() => readDispatchSecret()).toThrow(/ALERTS_DISPATCH_SECRET/);
  });

  it("reads VERCEL_ENV for the full settings, so production refuses capture", async () => {
    vi.stubEnv("APP_URL", "https://crm.example.com");
    vi.stubEnv("ALERTS_DISPATCH_SECRET", SECRET);
    vi.stubEnv("MAIL_PROVIDER", "capture");
    vi.stubEnv("VERCEL_ENV", "production");
    const { readAlertsConfig } = await import("./config");
    expect(() => readAlertsConfig()).toThrow(/MAIL_PROVIDER/);
  });
});
