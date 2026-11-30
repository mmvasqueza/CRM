// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createLogger, type LogSink } from "./log";

// T010 — logs carry only a request id, a lead id, an outcome code, a duration and a database
// error code (AC18, plan §0). Everything else is dropped before it reaches the sink, and so is a
// value of an allowed key that does not have that key's shape (an email passed as a request id).

const REQUEST = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const LEAD = "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910";
const PII = "ana@example.com +505 8888 Acme help 10.0.0.1";

function capture() {
  const lines: { level: string; line: string }[] = [];
  const sink: LogSink = (level, line) => lines.push({ level, line });
  return { lines, log: createLogger(sink) };
}

function only(lines: readonly { line: string }[]): Record<string, unknown> {
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]?.line ?? "") as Record<string, unknown>;
}

describe("log", () => {
  it("emits one JSON line with the allowed fields", () => {
    const { lines, log } = capture();
    log.info({ requestId: REQUEST, leadId: LEAD, outcome: "CREATED", ms: 42 });
    expect(lines[0]?.level).toBe("info");
    expect(only(lines)).toEqual({
      level: "info",
      requestId: REQUEST,
      leadId: LEAD,
      outcome: "CREATED",
      ms: 42,
    });
  });

  it("writes errors at the error level, with a database error code", () => {
    const { lines, log } = capture();
    log.error({
      requestId: REQUEST,
      outcome: "INTERNAL",
      ms: 3,
      code: "40001",
    });
    expect(lines[0]?.level).toBe("error");
    expect(only(lines)).toEqual({
      level: "error",
      requestId: REQUEST,
      outcome: "INTERNAL",
      ms: 3,
      code: "40001",
    });
  });

  it.each([
    "name",
    "email",
    "phone",
    "company",
    "challenge",
    "ip",
    "message",
    "stack",
    "body",
    "error",
  ])("drops a %s key and its value", (key) => {
    const { lines, log } = capture();
    log.info({
      requestId: REQUEST,
      outcome: "CREATED",
      ms: 1,
      [key]: PII,
    } as never);
    const entry = only(lines);
    expect(entry).not.toHaveProperty(key);
    expect(lines[0]?.line).not.toContain("ana@example.com");
    expect(lines[0]?.line).not.toContain("10.0.0.1");
  });

  it.each([
    ["requestId", "ana@example.com"],
    ["requestId", "not-a-uuid"],
    ["requestId", `${REQUEST} ana@example.com`],
    ["leadId", "Ana Pérez"],
    ["outcome", "Ana Pérez"],
    ["outcome", "created"],
    ["outcome", "X".repeat(65)],
    ["code", "ana@x"],
    ["code", "400010"],
    ["code", "4000"],
    ["ms", -1],
    ["ms", Number.NaN],
    ["ms", Number.POSITIVE_INFINITY],
    ["ms", "12"],
  ])(
    "drops %s = %j: a value without the key's shape never reaches the sink",
    (key, value) => {
      const { lines, log } = capture();
      const base: Record<string, unknown> = {
        requestId: REQUEST,
        outcome: "CREATED",
        ms: 1,
      };
      log.info({ ...base, [key]: value } as never);
      expect(only(lines)).not.toHaveProperty(key);
      if (typeof value === "string") {
        expect(lines[0]?.line).not.toContain(value);
      }
    },
  );

  it("rounds the duration to whole milliseconds", () => {
    const { lines, log } = capture();
    log.info({ requestId: REQUEST, outcome: "CREATED", ms: 12.6 });
    expect(only(lines)).toMatchObject({ ms: 13 });
  });

  it("accepts upper-case uuids and a zero duration", () => {
    const { lines, log } = capture();
    log.info({ requestId: REQUEST.toUpperCase(), outcome: "OK", ms: 0 });
    expect(only(lines)).toMatchObject({
      requestId: REQUEST.toUpperCase(),
      ms: 0,
    });
  });

  it("never throws, even on an entry that is not an object", () => {
    const { lines, log } = capture();
    expect(() => log.info(null as never)).not.toThrow();
    expect(() => log.error("ana@example.com" as never)).not.toThrow();
    expect(lines.map((l) => JSON.parse(l.line))).toEqual([
      { level: "info" },
      { level: "error" },
    ]);
  });

  it("reads only own keys: an inherited email never leaks", () => {
    const { lines, log } = capture();
    const entry = Object.create({
      email: PII,
      requestId: REQUEST,
      leadId: LEAD,
    }) as Record<string, unknown>;
    entry.outcome = "OK";
    log.info(entry as never);
    expect(only(lines)).toEqual({ level: "info", outcome: "OK" });
  });

  it("an entry whose allowed key throws on read never breaks the caller", () => {
    const { lines, log } = capture();
    const entry = {
      outcome: "OK",
      get requestId(): string {
        throw new Error("boom");
      },
    };
    expect(() => log.info(entry)).not.toThrow();
    expect(lines).toHaveLength(0);
  });

  it("a sink that throws never breaks the caller", () => {
    const log = createLogger(() => {
      throw new Error("disk full");
    });
    expect(() => log.info({ outcome: "OK", ms: 1 })).not.toThrow();
  });

  it("the default logger writes info to console.info and errors to console.error", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { log } = await import("./log");
    log.info({ requestId: REQUEST, outcome: "OK", ms: 1 });
    log.error({ requestId: REQUEST, outcome: "INTERNAL", ms: 1 });
    expect(info).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toMatchObject({
      level: "info",
      outcome: "OK",
    });
    info.mockRestore();
    error.mockRestore();
  });
});
