import "server-only";

// T013 — how the CRM sends email. One interface, two implementations: Resend for real mail
// (decision #11) and a capture fake for tests and E2E (plan §5: the provider is faked at the
// edge only). A failure throws MailError with a short code — never the provider's message,
// which can echo the recipient address.

export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /**
   * Same key on every retry of one alert: the provider then sends it at most once, even when a
   * timed-out attempt had in fact been accepted (Resend keeps keys for 24 h, the retry window).
   */
  readonly idempotencyKey?: string;
}

export interface MailAdapter {
  send(message: MailMessage): Promise<void>;
}

export class MailError extends Error {
  constructor(readonly code: string) {
    super(`mail send failed (${code})`);
    this.name = "MailError";
  }
}

export const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_TIMEOUT_MS = 10_000;

export interface ResendOptions {
  readonly apiKey: string;
  /** Verified sender, e.g. `CRM <alerts@example.com>`. */
  readonly from: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export function createResendAdapter(options: ResendOptions): MailAdapter {
  const fetchFn = options.fetch ?? fetch;
  return {
    async send(message) {
      let response: Response;
      try {
        response = await fetchFn(RESEND_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            "content-type": "application/json",
            ...(message.idempotencyKey
              ? { "idempotency-key": message.idempotencyKey }
              : {}),
          },
          body: JSON.stringify({
            from: options.from,
            to: [message.to],
            subject: message.subject,
            html: message.html,
            text: message.text,
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        });
      } catch (error) {
        const timedOut =
          error instanceof DOMException &&
          (error.name === "TimeoutError" || error.name === "AbortError");
        throw new MailError(timedOut ? "TIMEOUT" : "NETWORK");
      }
      if (!response.ok) throw new MailError(`HTTP_${response.status}`);
    },
  };
}

/** How many messages the capture box keeps; older ones are dropped (bounded memory). */
export const CAPTURE_LIMIT = 200;

/** Keeps the last CAPTURE_LIMIT messages in memory instead of sending them (tests, E2E). */
export function createCaptureAdapter(): MailAdapter & {
  readonly sent: readonly MailMessage[];
} {
  const sent: MailMessage[] = [];
  return {
    sent,
    send(message) {
      sent.push(message);
      if (sent.length > CAPTURE_LIMIT)
        sent.splice(0, sent.length - CAPTURE_LIMIT);
      return Promise.resolve();
    },
  };
}
