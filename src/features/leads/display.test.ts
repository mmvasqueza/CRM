import { describe, expect, it, vi } from "vitest";
import {
  CHANNEL_LABELS,
  COMPANY_SIZE_LABELS,
  CRM_TIME_ZONE,
  formatWhen,
  LANGUAGE_LABELS,
  SERVICE_LABELS,
  STATUS_LABELS,
  statusPillClass,
} from "./display";

// T019 — how a lead's status and times are shown. The status is always a word (never colour
// alone, P20); times are shown in the team's own time zone, whatever the server's is.

describe("STATUS_LABELS", () => {
  it("names every status in plain words", () => {
    expect(STATUS_LABELS).toEqual({
      new: "New",
      contacted: "Contacted",
      qualified: "Qualified",
      disqualified: "Disqualified",
    });
  });
});

describe("labels for what the website form stores (T020)", () => {
  it("names every company size, service, language and channel in plain words", () => {
    expect(COMPANY_SIZE_LABELS).toEqual({
      micro: "Micro",
      pequena: "Small",
      mediana: "Medium",
      grande: "Large",
    });
    expect(SERVICE_LABELS).toEqual({
      gestion: "Business management",
      web: "Website",
      apps: "Apps",
      ia: "AI",
      automatizacion: "Automation",
    });
    expect(LANGUAGE_LABELS).toEqual({ es: "Spanish", en: "English" });
    expect(CHANNEL_LABELS).toEqual({ website: "Website form" });
  });
});

describe("statusPillClass", () => {
  it("gives each status its own tint", () => {
    const classes = new Set(
      (["new", "contacted", "qualified", "disqualified"] as const).map(
        statusPillClass,
      ),
    );
    expect(classes.size).toBe(4);
  });
});

describe("formatWhen", () => {
  it("shows the time in Nicaragua (UTC−6), not the server's zone", () => {
    expect(CRM_TIME_ZONE).toBe("America/Managua");
    expect(formatWhen("2026-11-30T16:22:00.000Z")).toBe("30 Nov 2026, 10:22");
  });

  it("rolls back to the previous day before 06:00 UTC", () => {
    expect(formatWhen("2026-12-01T03:05:00.000Z")).toBe("30 Nov 2026, 21:05");
  });

  it("ignores the machine's own time zone (review L244: this machine already runs on UTC−6)", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.resetModules();
    try {
      const fresh = await import("./display");
      expect(fresh.formatWhen("2026-11-30T16:22:00.000Z")).toBe(
        "30 Nov 2026, 10:22",
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
