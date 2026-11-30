// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  INTAKE_LIMITS,
  normalizeEmail,
  parseIntake,
  toSubmitPayload,
} from "./schema";

// T009 — the intake body is checked at the boundary (constitution P9). A bad body is refused with
// the NAMES of the wrong fields only (AC2): values never come back, since they are personal data.

const valid = {
  name: "Ana Pérez",
  company: "Acme",
  email: "ana@example.com",
  phone: "+505 8888 0000",
  companySize: "pequena",
  service: "web",
  challenge: "We need a website.",
  language: "es",
  consent: true,
  consentVersion: "v1",
  turnstileToken: "token",
  website: "",
};

function without(
  body: Record<string, unknown>,
  ...keys: string[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => !keys.includes(key)),
  );
}

function fieldsOf(body: unknown): readonly string[] {
  const result = parseIntake(body);
  if (result.ok) throw new Error("expected the body to be refused");
  return result.fields;
}

describe("INTAKE_LIMITS", () => {
  it("matches the spec and the database columns exactly", () => {
    // Plan §0 limits + leads/enquiries CHECKs; the email cap is RFC 5321's path limit.
    expect(INTAKE_LIMITS).toEqual({
      name: 200,
      company: 200,
      email: 254,
      phone: 30,
      challenge: 5000,
      consentVersion: 20,
      honeypot: 500,
      turnstileToken: 4096,
    });
  });
});

describe("parseIntake — accepted bodies", () => {
  it("accepts a full valid body and keeps every field", () => {
    expect(parseIntake(valid)).toEqual({ ok: true, data: valid });
  });

  it("accepts a body with only the required fields", () => {
    const required = without(valid, "phone", "companySize", "service");
    const result = parseIntake(required);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.phone).toBeUndefined();
    expect(result.data.companySize).toBeUndefined();
    expect(result.data.service).toBeUndefined();
  });

  it("treats empty optional fields as not given (an unselected select sends '')", () => {
    const result = parseIntake({
      ...valid,
      phone: "  ",
      companySize: "",
      service: "",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.phone).toBeUndefined();
    expect(result.data.companySize).toBeUndefined();
    expect(result.data.service).toBeUndefined();
  });

  it("trims text fields and normalises the email (AC25)", () => {
    const result = parseIntake({
      ...valid,
      name: "  Ana  ",
      company: " Acme ",
      email: " Ana@X.com ",
      phone: " 8888 ",
      challenge: "  Help  ",
      consentVersion: " v1 ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      name: "Ana",
      company: "Acme",
      email: "ana@x.com",
      phone: "8888",
      challenge: "Help",
      consentVersion: "v1",
    });
  });

  it("drops keys the contract does not name (a caller cannot smuggle a channel or a status)", () => {
    const result = parseIntake({
      ...valid,
      channel: "whatsapp",
      status: "qualified",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).not.toHaveProperty("channel");
    expect(result.data).not.toHaveProperty("status");
  });

  it("lets a missing Turnstile token and honeypot through as empty — later checks refuse them as spam, not as a field error", () => {
    const rest = without(valid, "turnstileToken", "website");
    const result = parseIntake(rest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.turnstileToken).toBe("");
    expect(result.data.website).toBe("");
  });

  it("keeps a filled honeypot so the route can refuse it as spam", () => {
    const result = parseIntake({ ...valid, website: "http://spam.example" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.website).toBe("http://spam.example");
  });

  it.each(["micro", "pequena", "mediana", "grande"])(
    "accepts company size %s",
    (companySize) => {
      expect(parseIntake({ ...valid, companySize }).ok).toBe(true);
    },
  );

  it.each(["gestion", "web", "apps", "ia", "automatizacion"])(
    "accepts service %s",
    (service) => {
      expect(parseIntake({ ...valid, service }).ok).toBe(true);
    },
  );

  it.each(["es", "en"])("accepts language %s", (language) => {
    expect(parseIntake({ ...valid, language }).ok).toBe(true);
  });

  it("accepts every text field at its exact maximum length", () => {
    const result = parseIntake({
      ...valid,
      name: "n".repeat(INTAKE_LIMITS.name),
      company: "c".repeat(INTAKE_LIMITS.company),
      phone: "1".repeat(INTAKE_LIMITS.phone),
      challenge: "x".repeat(INTAKE_LIMITS.challenge),
      consentVersion: "v".repeat(INTAKE_LIMITS.consentVersion),
      email: `${"a".repeat(64)}@${"b".repeat(INTAKE_LIMITS.email - 64 - 1 - 4)}.com`,
      website: "w".repeat(INTAKE_LIMITS.honeypot),
      turnstileToken: "t".repeat(INTAKE_LIMITS.turnstileToken),
    });
    expect(result.ok).toBe(true);
  });
});

describe("parseIntake — refused bodies name the wrong fields (AC2, AC2b)", () => {
  it.each([
    "name",
    "company",
    "email",
    "challenge",
    "language",
    "consent",
    "consentVersion",
  ])("a missing %s is reported by name", (field) => {
    const body: Record<string, unknown> = { ...valid };
    delete body[field];
    expect(fieldsOf(body)).toEqual([field]);
  });

  it.each(["name", "company", "email", "challenge", "consentVersion"])(
    "a whitespace-only %s counts as missing",
    (field) => {
      expect(fieldsOf({ ...valid, [field]: " \t\n " })).toEqual([field]);
    },
  );

  it.each([
    "not-an-email",
    "ana@",
    "@example.com",
    "ana @example.com",
    "ana@example",
    "ana@@example.com",
  ])("a malformed email %j is refused", (email) => {
    expect(fieldsOf({ ...valid, email })).toEqual(["email"]);
  });

  it.each([false, "true", 1, null, "yes"])(
    "consent %j is refused — only the boolean true counts (AC2b)",
    (consent) => {
      expect(fieldsOf({ ...valid, consent })).toEqual(["consent"]);
    },
  );

  it.each([
    ["companySize", "huge"],
    ["companySize", "Micro"],
    ["companySize", "pequeña"],
    ["service", "seo"],
    ["service", " web"],
    ["language", "fr"],
    ["language", "ES"],
  ])("%s %j outside the website's list is refused", (field, value) => {
    expect(fieldsOf({ ...valid, [field]: value })).toEqual([field]);
  });

  it.each([
    ["name", INTAKE_LIMITS.name],
    ["company", INTAKE_LIMITS.company],
    ["phone", INTAKE_LIMITS.phone],
    ["challenge", INTAKE_LIMITS.challenge],
    ["consentVersion", INTAKE_LIMITS.consentVersion],
    ["website", INTAKE_LIMITS.honeypot],
    ["turnstileToken", INTAKE_LIMITS.turnstileToken],
  ] as const)("%s one character over its limit is refused", (field, max) => {
    expect(fieldsOf({ ...valid, [field]: "x".repeat(max + 1) })).toEqual([
      field,
    ]);
  });

  it("a challenge of 5,001 characters is refused (spec limit 5,000)", () => {
    expect(INTAKE_LIMITS.challenge).toBe(5000);
    expect(fieldsOf({ ...valid, challenge: "x".repeat(5001) })).toEqual([
      "challenge",
    ]);
  });

  it("an email one character over the limit is refused", () => {
    const email = `${"a".repeat(64)}@${"b".repeat(INTAKE_LIMITS.email - 64 - 1 - 4 + 1)}.com`;
    expect(email.length).toBe(INTAKE_LIMITS.email + 1);
    expect(fieldsOf({ ...valid, email })).toEqual(["email"]);
  });

  it.each([
    ["name", 42],
    ["email", ["a@b.co"]],
    ["challenge", { text: "x" }],
    ["phone", 88880000],
    ["website", false],
  ])("%s of the wrong type is refused", (field, value) => {
    expect(fieldsOf({ ...valid, [field]: value })).toEqual([field]);
  });

  it.each(["name", "company", "phone", "challenge", "consentVersion"])(
    "a NUL character in %s is a field error, not a database error (jsonb refuses NUL)",
    (field) => {
      expect(fieldsOf({ ...valid, [field]: "A\u0000b" })).toEqual([field]);
    },
  );

  it("reports every wrong field once, in the contract's order", () => {
    expect(
      fieldsOf({
        ...valid,
        challenge: "",
        name: "",
        email: "bad",
        consent: false,
      }),
    ).toEqual(["name", "email", "challenge", "consent"]);
  });

  it.each([null, "a string", 42, [valid], undefined])(
    "a body that is not an object (%j) is refused with no field names",
    (body) => {
      expect(parseIntake(body)).toEqual({ ok: false, fields: [] });
    },
  );

  it("never echoes a submitted value in the refusal", () => {
    const result = parseIntake({
      ...valid,
      email: "secret-value-123@ example.com",
      name: "secret-name-456".repeat(20),
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain("secret-value-123");
    expect(text).not.toContain("secret-name-456");
  });
});

describe("normalizeEmail", () => {
  it('turns " Ana@X.com " into "ana@x.com" (AC25)', () => {
    expect(normalizeEmail(" Ana@X.com ")).toBe("ana@x.com");
  });

  it("trims tabs and newlines too", () => {
    expect(normalizeEmail("\tANA@x.COM\n")).toBe("ana@x.com");
  });

  it("leaves an already normal email unchanged", () => {
    expect(normalizeEmail("ana@x.com")).toBe("ana@x.com");
  });
});

describe("toSubmitPayload", () => {
  it("maps the checked body to submit_enquiry's keys, with the consent time given", () => {
    const result = parseIntake(valid);
    if (!result.ok) throw new Error("valid body refused");
    const at = new Date("2026-11-29T10:00:00.000Z");
    expect(toSubmitPayload(result.data, at)).toEqual({
      name: "Ana Pérez",
      company: "Acme",
      email: "ana@example.com",
      phone: "+505 8888 0000",
      company_size: "pequena",
      service: "web",
      challenge: "We need a website.",
      language: "es",
      consent_at: "2026-11-29T10:00:00.000Z",
      consent_version: "v1",
    });
  });

  it("sends absent optional fields as null and never a channel, token or honeypot", () => {
    const result = parseIntake({
      ...valid,
      phone: "",
      companySize: "",
      service: "",
    });
    if (!result.ok) throw new Error("valid body refused");
    const payload = toSubmitPayload(result.data, new Date(0));
    expect(payload).toMatchObject({
      phone: null,
      company_size: null,
      service: null,
    });
    expect(Object.keys(payload).sort()).toEqual(
      [
        "challenge",
        "company",
        "company_size",
        "consent_at",
        "consent_version",
        "email",
        "language",
        "name",
        "phone",
        "service",
      ].sort(),
    );
  });
});
