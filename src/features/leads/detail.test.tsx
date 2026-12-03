import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LeadDetailView } from "./LeadDetail";
import type { EnquiryView, LeadDetail } from "./queries";

// T020 — the lead detail screen as the owner approved it (T018): everything the person sent, every
// enquiry with its time and fields, and the consent time and wording version (AC1, AC6).

const FIRST = "2026-11-29T23:05:00.000Z"; // 29 Nov 2026, 17:05 in Managua
const REPEAT = "2026-11-30T16:22:00.000Z"; // 30 Nov 2026, 10:22

const repeat: EnquiryView = {
  id: "e2",
  submittedAt: REPEAT,
  channel: "website",
  name: "Grace J.",
  company: "Bluefields Tours Ltd",
  phone: null,
  companySize: null,
  service: null,
  challenge: "Following up: we also want online booking.",
  language: "es",
  consentAt: REPEAT,
  consentVersion: "v2",
};

const first: EnquiryView = {
  id: "e1",
  submittedAt: FIRST,
  channel: "website",
  name: "Grace Johnson",
  company: "Bluefields Tours",
  phone: "+505 5555 0123",
  companySize: "pequena",
  service: "web",
  challenge: "We take bookings by WhatsApp only.\nWe need a simple website.",
  language: "en",
  consentAt: FIRST,
  consentVersion: "v1",
};

const lead: LeadDetail = {
  id: "0b0e5d8c-6f2a-4c55-9b7a-000000000001",
  name: "Grace Johnson",
  email: "grace@example.org",
  company: "Bluefields Tours",
  phone: "+505 5555 0123",
  companySize: "pequena",
  service: "web",
  language: "en",
  status: "contacted",
  ownerId: "6f1c2a8e-1111-4a5b-9c3d-000000000001",
  ownerEmail: "sofia@example.com",
  receivedAt: FIRST,
  consentAt: FIRST,
  consentVersion: "v1",
  enquiries: [repeat, first],
  members: [],
};

function show(value: LeadDetail = lead) {
  return render(<LeadDetailView lead={value} />);
}

describe("LeadDetailView", () => {
  it("leads back to the list and names the lead, its status, owner and first contact", () => {
    show();

    expect(screen.getByRole("link", { name: "← All leads" })).toHaveAttribute(
      "href",
      "/leads",
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Grace Johnson" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Contacted")).toBeInTheDocument();
    const summary = screen.getByText(/First received/);
    expect(summary).toHaveTextContent("Bluefields Tours");
    expect(summary).toHaveTextContent("Owner: sofia@example.com");
    expect(summary).toHaveTextContent("First received 29 Nov 2026, 17:05");
  });

  it("says Unassigned, or Former member, when there is no owner to show", () => {
    show({ ...lead, ownerId: null, ownerEmail: null });
    expect(screen.getByText(/First received/)).toHaveTextContent(
      "Owner: Unassigned",
    );
  });

  it("names a former member as such, never as unassigned", () => {
    show({ ...lead, ownerEmail: null });
    expect(screen.getByText(/First received/)).toHaveTextContent(
      "Owner: Former member",
    );
  });

  it("lists the contact details in words, with links to email and call, and the consent (AC1)", () => {
    show();

    const contact = screen.getByRole("region", { name: "Contact" });
    const value = (term: string) =>
      within(contact).getByText(term, { selector: "dt" }).nextElementSibling;
    expect(
      within(contact).getByRole("link", { name: "grace@example.org" }),
    ).toHaveAttribute("href", "mailto:grace@example.org");
    expect(
      within(contact).getByRole("link", { name: "+505 5555 0123" }),
    ).toHaveAttribute("href", "tel:+50555550123");
    expect(value("Company")).toHaveTextContent("Bluefields Tours");
    expect(value("Company size")).toHaveTextContent("Small");
    expect(value("Service")).toHaveTextContent("Website");
    expect(value("Language")).toHaveTextContent("English");
    expect(value("Consent")).toHaveTextContent(
      "Given 29 Nov 2026, 17:05 · wording version v1",
    );
  });

  it.each([
    ["a query", "grace@example.org?bcc=x@evil.test"],
    [
      "a percent-encoded new line (L250)",
      "grace@example.org%0ABcc:x@evil.test",
    ],
    ["an ampersand", "grace@example.org&cc=x@evil.test"],
    ["a hash", "grace@example.org#x"],
    ["a comma: a second recipient", "grace@example.org,x@evil.test"],
    ["a semicolon: a second recipient", "grace@example.org;x@evil.test"],
    ["a quote", 'gr"ace@example.org'],
    ["an opening angle bracket", "grace<x@example.org"],
    ["a closing angle bracket", "grace>x@example.org"],
    ["a backslash", "gr\\ace@example.org"],
    ["a space", "grace @example.org"],
  ])(
    "shows an email with %s as plain text, never as a link (no added recipients or headers)",
    (_what, email) => {
      show({ ...lead, email });

      const contact = screen.getByRole("region", { name: "Contact" });
      expect(within(contact).queryByRole("link", { name: /@/ })).toBeNull();
      expect(contact).toHaveTextContent(email);
    },
  );

  it("shows a phone with no digits as plain text, never as an empty call link", () => {
    show({ ...lead, phone: "n/a" });

    const contact = screen.getByRole("region", { name: "Contact" });
    expect(within(contact).getByText("n/a").closest("a")).toBeNull();
  });

  it("shows a code it has no word for as the code itself, never as nothing", () => {
    show({ ...lead, companySize: "xl", service: "consulting" });

    const contact = screen.getByRole("region", { name: "Contact" });
    const value = (term: string) =>
      within(contact).getByText(term, { selector: "dt" }).nextElementSibling;
    expect(value("Company size")).toHaveTextContent("xl");
    expect(value("Service")).toHaveTextContent("consulting");
  });

  it("says the contact details are as first sent, since later enquiries may differ (L254)", () => {
    show();

    expect(screen.getByRole("region", { name: "Contact" })).toHaveTextContent(
      "As first sent. Later enquiries below may differ.",
    );
  });

  it("gives each enquiry its own label, even within the same minute", () => {
    show({ ...lead, enquiries: [repeat, { ...repeat, id: "e3" }] });

    expect(
      screen
        .getAllByRole("article")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual([
      "Enquiry 1 of 2, 30 Nov 2026, 10:22",
      "Enquiry 2 of 2, 30 Nov 2026, 10:22",
    ]);
  });

  it("says Not given for what the person left blank", () => {
    show({ ...lead, phone: null, companySize: null, service: null });

    const contact = screen.getByRole("region", { name: "Contact" });
    const value = (term: string) =>
      within(contact).getByText(term, { selector: "dt" }).nextElementSibling;
    expect(value("Phone")).toHaveTextContent("Not given");
    expect(value("Company size")).toHaveTextContent("Not given");
    expect(value("Service")).toHaveTextContent("Not given");
    expect(within(contact).queryByRole("link", { name: /^\+/ })).toBeNull();
  });

  it("shows every enquiry, newest first, with its time, channel, language, message, fields and consent (AC6)", () => {
    show();

    const history = screen.getByRole("region", { name: "Enquiries (2)" });
    const items = within(history).getAllByRole("article");
    expect(items).toHaveLength(2);

    const [newest, oldest] = items as [HTMLElement, HTMLElement];
    expect(within(newest).getByText("30 Nov 2026, 10:22")).toHaveAttribute(
      "datetime",
      REPEAT,
    );
    expect(newest).toHaveTextContent("Website form · Spanish");
    expect(newest).toHaveTextContent(
      "Following up: we also want online booking.",
    );
    expect(newest).toHaveTextContent(
      "As sent: Grace J. · Bluefields Tours Ltd · phone not given",
    );
    expect(newest).toHaveTextContent("Consent 30 Nov 2026, 10:22 (v2)");

    expect(within(oldest).getByText("29 Nov 2026, 17:05")).toHaveAttribute(
      "datetime",
      FIRST,
    );
    expect(oldest).toHaveTextContent("Website form · English");
    expect(oldest).toHaveTextContent(
      "As sent: Grace Johnson · Bluefields Tours · +505 5555 0123 · Small · Website",
    );
    expect(oldest).toHaveTextContent("Consent 29 Nov 2026, 17:05 (v1)");
  });

  it("keeps the line breaks of a message", () => {
    show();

    const message = screen.getByText(/We take bookings by WhatsApp only\./);
    expect(message.textContent).toBe(
      "We take bookings by WhatsApp only.\nWe need a simple website.",
    );
    expect(message).toHaveClass("whitespace-pre-line");
  });
});
