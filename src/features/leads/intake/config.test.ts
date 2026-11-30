// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseIntakeConfig, readIntakeConfig } from "./config";

// T012 — the intake's settings. A bad one throws naming the variable, never its value.

vi.mock("server-only", () => ({}));

const SALT = "s".repeat(32);
const good = {
  INTAKE_ALLOWED_ORIGINS: "https://site.example",
  TURNSTILE_SECRET_KEY: "0x-secret-value",
  RATE_LIMIT_SALT: SALT,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseIntakeConfig", () => {
  it("reads valid settings, trimming spaces", () => {
    expect(
      parseIntakeConfig({
        ...good,
        TURNSTILE_SECRET_KEY: " 0x-secret-value ",
        RATE_LIMIT_SALT: `  ${SALT}  `,
      }),
    ).toEqual({
      allowedOrigins: ["https://site.example"],
      turnstileSecret: "0x-secret-value",
      rateLimitSalt: SALT,
    });
  });

  it.each([
    ["TURNSTILE_SECRET_KEY", ""],
    ["TURNSTILE_SECRET_KEY", "   "],
    ["TURNSTILE_SECRET_KEY", undefined],
    ["RATE_LIMIT_SALT", "s".repeat(31)],
    ["RATE_LIMIT_SALT", undefined],
    ["INTAKE_ALLOWED_ORIGINS", "https://site.example/path"],
    ["INTAKE_ALLOWED_ORIGINS", undefined],
  ])("throws naming %s when it is %j", (name, value) => {
    expect(() => parseIntakeConfig({ ...good, [name]: value })).toThrow(
      new RegExp(name),
    );
  });

  it("names every bad variable at once and echoes no value", () => {
    let message = "";
    try {
      parseIntakeConfig({
        ...good,
        TURNSTILE_SECRET_KEY: "",
        RATE_LIMIT_SALT: "short-secret-salt",
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("TURNSTILE_SECRET_KEY");
    expect(message).toContain("RATE_LIMIT_SALT");
    expect(message).not.toContain("short-secret-salt");
  });
});

describe("Cloudflare test secrets", () => {
  it.each([
    "1x0000000000000000000000000000000AA",
    "2x0000000000000000000000000000000AA",
    "3x0000000000000000000000000000000AA",
  ])("refuses %s in production", (secret) => {
    expect(() =>
      parseIntakeConfig({
        ...good,
        TURNSTILE_SECRET_KEY: secret,
        VERCEL_ENV: "production",
      }),
    ).toThrow(/TURNSTILE_SECRET_KEY/);
  });

  it.each(["preview", "development", undefined])(
    "allows them when VERCEL_ENV is %j (local, CI, previews)",
    (env) => {
      expect(
        parseIntakeConfig({
          ...good,
          TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
          VERCEL_ENV: env,
        }).turnstileSecret,
      ).toBe("1x0000000000000000000000000000000AA");
    },
  );

  it("allows a real secret in production", () => {
    expect(
      parseIntakeConfig({ ...good, VERCEL_ENV: "production" }).turnstileSecret,
    ).toBe("0x-secret-value");
  });
});

describe("readIntakeConfig", () => {
  it("reads VERCEL_ENV, so production refuses a Cloudflare test secret", () => {
    for (const [name, value] of Object.entries(good)) vi.stubEnv(name, value);
    vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => readIntakeConfig()).toThrow(/TURNSTILE_SECRET_KEY/);
  });

  it("reads the three variables from the environment", () => {
    for (const [name, value] of Object.entries(good)) vi.stubEnv(name, value);
    expect(readIntakeConfig()).toEqual({
      allowedOrigins: ["https://site.example"],
      turnstileSecret: "0x-secret-value",
      rateLimitSalt: SALT,
    });
  });
});
