// T013 — the new-lead alert email (AC21). It names the lead and links to it in the CRM; the
// enquirer's email, phone and challenge text never go in an email (they stay behind sign-in).
// The input type only HAS the safe fields, and the renderer reads nothing else.

export type AlertKind = "new_lead" | "repeat_enquiry";

export interface AlertLead {
  readonly id: string;
  readonly name: string;
  readonly company: string;
  readonly service: string | null;
  readonly receivedAt: Date;
}

export interface AlertMail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

const SERVICE_LABELS: Readonly<Record<string, string>> = {
  gestion: "Gestión",
  web: "Web",
  apps: "Apps",
  ia: "IA",
  automatizacion: "Automatización",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The team works in Nicaragua; times read as local time there (UTC-6, no daylight saving).
const RECEIVED_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Managua",
  dateStyle: "medium",
  timeStyle: "short",
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** One line: no CR/LF can reach a mail header. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function leadUrl(appUrl: string, id: string): string {
  if (!UUID.test(id)) throw new Error("renderAlert: lead id is not a uuid");
  let base: URL;
  try {
    base = new URL(appUrl);
  } catch {
    throw new Error("renderAlert: APP_URL is not a URL");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("renderAlert: APP_URL must be http(s)");
  }
  return `${base.origin}${base.pathname.replace(/\/+$/, "")}/leads/${id}`;
}

export function renderAlert(input: {
  readonly lead: AlertLead;
  readonly kind: AlertKind;
  readonly appUrl: string;
}): AlertMail {
  const { id, name, company, service, receivedAt } = input.lead;
  const link = leadUrl(input.appUrl, id);
  // Own keys only: a stray value such as "constructor" must not resolve to a prototype member.
  const serviceLabel =
    service && Object.hasOwn(SERVICE_LABELS, service)
      ? (SERVICE_LABELS[service] ?? "Not given")
      : "Not given";
  const received = RECEIVED_FORMAT.format(receivedAt);
  const heading =
    input.kind === "new_lead"
      ? "New lead"
      : "New enquiry from an existing lead";

  const subject = `${heading}: ${oneLine(name)} (${oneLine(company)})`;

  const text = [
    `${heading} in the CRM.`,
    "",
    `Name: ${oneLine(name)}`,
    `Company: ${oneLine(company)}`,
    `Service: ${serviceLabel}`,
    `Received: ${received}`,
    "",
    `Open the lead: ${link}`,
  ].join("\n");

  const row = (label: string, value: string) =>
    `<tr><th align="left">${label}</th><td>${escapeHtml(value)}</td></tr>`;
  const html = [
    `<p>${escapeHtml(heading)} in the CRM.</p>`,
    "<table>",
    row("Name", name),
    row("Company", company),
    row("Service", serviceLabel),
    row("Received", received),
    "</table>",
    `<p><a href="${escapeHtml(link)}">Open the lead</a></p>`,
    `<p>${escapeHtml(link)}</p>`,
  ].join("\n");

  return { subject, html, text };
}
