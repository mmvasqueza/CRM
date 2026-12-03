// T010 — the only logger the app uses. Personal data never reaches a log (AC18, constitution
// P18): an entry may carry ONLY the keys below, and each value must have its key's shape. Any
// other key, and any value of the wrong shape, is dropped — an allow-list, never a deny-list.

export type LogLevel = "info" | "error";

export interface LogEntry {
  readonly requestId?: string;
  readonly leadId?: string;
  /** An upper-case outcome code, e.g. CREATED, RATE_LIMITED. */
  readonly outcome?: string;
  /** Duration in milliseconds. */
  readonly ms?: number;
  /** A five-character Postgres SQLSTATE, e.g. 40001. */
  readonly code?: string;
}

export type LogSink = (level: LogLevel, line: string) => void;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOME = /^[A-Z][A-Z0-9_]{0,63}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

const isString = (pattern: RegExp) => (value: unknown) =>
  typeof value === "string" && pattern.test(value);

const RULES: Readonly<Record<keyof LogEntry, (value: unknown) => boolean>> = {
  requestId: isString(UUID),
  leadId: isString(UUID),
  outcome: isString(OUTCOME),
  ms: (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0,
  code: isString(SQLSTATE),
};

function clean(entry: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (typeof entry !== "object" || entry === null) return out;
  for (const [key, check] of Object.entries(RULES)) {
    if (!Object.hasOwn(entry, key)) continue;
    const value: unknown = (entry as Record<string, unknown>)[key];
    if (!check(value)) continue;
    out[key] = key === "ms" ? Math.round(value as number) : (value as string);
  }
  return out;
}

export function createLogger(sink: LogSink) {
  const write = (level: LogLevel, entry: LogEntry) => {
    try {
      sink(level, JSON.stringify({ level, ...clean(entry) }));
    } catch {
      // A failing log sink must never fail the request it describes.
    }
  };
  return {
    info: (entry: LogEntry) => write("info", entry),
    error: (entry: LogEntry) => write("error", entry),
  };
}

const consoleSink: LogSink = (level, line) => {
  if (level === "error") console.error(line);
  else console.info(line);
};

export const log = createLogger(consoleSink);
