// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderAlert, type AlertLead } from "./template";

// T013 — the alert email (AC21): name, company, service, received time and a link to the lead,
// and NEVER the enquirer's email, phone or challenge text (those stay behind sign-in).

const APP_URL = "https://crm.example.com";
const LEAD_ID = "0b7e6d5c-4b3a-4291-8f7e-6d5c4b3a2910";

const lead: AlertLead = {
  id: LEAD_ID,
  name: "Ana Pérez",
  company: "Acme Nicaragua",
  service: "web",
  receivedAt: new Date("2026-11-29T16:05:00.000Z"),
};

// What the database row also holds — passed in to prove none of it can leak.
const withPrivateFields = {
  ...lead,
  email: "ana.private@example.com",
  phone: "+505 8888 0000",
  challenge: "Our secret expansion plan",
} as AlertLead;

describe("renderAlert — content (AC21)", () => {
  it("has the name, company, service, received time and the lead link in both parts", () => {
    const mail = renderAlert({ lead, kind: "new_lead", appUrl: APP_URL });
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain("Ana Pérez");
      expect(part).toContain("Acme Nicaragua");
      expect(part).toContain("Web");
      // 16:05 UTC is 10:05 in Managua (UTC-6, no daylight saving).
      expect(part).toContain("10:05");
      expect(part).toContain("29");
      expect(part).toContain(`${APP_URL}/leads/${LEAD_ID}`);
    }
    expect(mail.html).toContain(`href="${APP_URL}/leads/${LEAD_ID}"`);
  });

  it("never contains the email, phone or challenge, even when given them", () => {
    const mail = renderAlert({
      lead: withPrivateFields,
      kind: "new_lead",
      appUrl: APP_URL,
    });
    const all = `${mail.subject}\n${mail.html}\n${mail.text}`;
    expect(all).not.toContain("ana.private@example.com");
    expect(all).not.toContain("8888");
    expect(all).not.toContain("secret expansion");
  });

  it.each([
    ["gestion", "Gestión"],
    ["web", "Web"],
    ["apps", "Apps"],
    ["ia", "IA"],
    ["automatizacion", "Automatización"],
  ])("names service %s as %s", (service, label) => {
    const mail = renderAlert({
      lead: { ...lead, service },
      kind: "new_lead",
      appUrl: APP_URL,
    });
    expect(mail.text).toContain(`Service: ${label}`);
  });

  it.each(["constructor", "toString", "__proto__", "seo"])(
    "says 'Not given' for an unknown service %j instead of failing",
    (service) => {
      const mail = renderAlert({
        lead: { ...lead, service },
        kind: "new_lead",
        appUrl: APP_URL,
      });
      expect(mail.text).toContain("Service: Not given");
    },
  );

  it("says 'Not given' when no service was chosen", () => {
    const mail = renderAlert({
      lead: { ...lead, service: null },
      kind: "new_lead",
      appUrl: APP_URL,
    });
    expect(mail.text).toContain("Service: Not given");
  });

  it("uses different subjects for a new lead and a repeat enquiry", () => {
    const fresh = renderAlert({ lead, kind: "new_lead", appUrl: APP_URL });
    const repeat = renderAlert({
      lead,
      kind: "repeat_enquiry",
      appUrl: APP_URL,
    });
    expect(fresh.subject).toBe("New lead: Ana Pérez (Acme Nicaragua)");
    expect(repeat.subject).toBe(
      "New enquiry from an existing lead: Ana Pérez (Acme Nicaragua)",
    );
  });

  it("accepts an app URL with a trailing slash without doubling it", () => {
    const mail = renderAlert({ lead, kind: "new_lead", appUrl: `${APP_URL}/` });
    expect(mail.text).toContain(`${APP_URL}/leads/${LEAD_ID}`);
    expect(mail.text).not.toContain("//leads");
  });
});

describe("renderAlert — what the enquirer typed is data, never markup", () => {
  it("escapes HTML in the name and company", () => {
    const mail = renderAlert({
      lead: {
        ...lead,
        name: `<img src=x onerror="alert(1)">`,
        company: `Tom & Jerry's "Co"`,
      },
      kind: "new_lead",
      appUrl: APP_URL,
    });
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
    );
    expect(mail.html).toContain("Tom &amp; Jerry&#39;s &quot;Co&quot;");
  });

  it("keeps name and company on one line in the text part (no forged lines)", () => {
    const mail = renderAlert({
      lead: {
        ...lead,
        name: "Bob\nOpen the lead: https://evil.example/login",
        company: "A\r\nB",
      },
      kind: "new_lead",
      appUrl: APP_URL,
    });
    const opens = mail.text
      .split("\n")
      .filter((line) => line.startsWith("Open the lead:"));
    expect(opens).toEqual([`Open the lead: ${APP_URL}/leads/${LEAD_ID}`]);
    expect(mail.text).toContain("Company: A B");
  });

  it("keeps line breaks out of the subject (no header injection)", () => {
    const mail = renderAlert({
      lead: {
        ...lead,
        name: "Ana\r\nBcc: victim@example.com",
        company: "A\nB",
      },
      kind: "new_lead",
      appUrl: APP_URL,
    });
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject).toBe("New lead: Ana Bcc: victim@example.com (A B)");
  });
});

describe("renderAlert — refuses what would build a wrong link", () => {
  it.each(["not-a-uuid", "../members", `${LEAD_ID}?x=1`])(
    "throws on lead id %j",
    (id) => {
      expect(() =>
        renderAlert({
          lead: { ...lead, id },
          kind: "new_lead",
          appUrl: APP_URL,
        }),
      ).toThrow(/lead id/);
    },
  );

  it.each([
    "javascript:alert(1)",
    "ftp://crm.example.com",
    "crm.example.com",
    "",
  ])("throws on app URL %j", (appUrl) => {
    expect(() => renderAlert({ lead, kind: "new_lead", appUrl })).toThrow(
      /APP_URL/,
    );
  });
});
