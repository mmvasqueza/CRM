// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  CAPTURE_LIMIT,
  MailError,
  RESEND_URL,
  createCaptureAdapter,
  createResendAdapter,
} from "./mail";

// T013 — the mail adapters. Resend is faked at fetch: what is under test is our request and our
// error handling, never Resend itself.

vi.mock("server-only", () => ({}));

type Fetch = typeof fetch;
const message = {
  to: "member@example.com",
  subject: "New lead: Ana (Acme)",
  html: "<p>hi</p>",
  text: "hi",
};

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(MailError);
    return (error as MailError).code;
  }
  throw new Error("expected a rejection");
}

describe("createResendAdapter", () => {
  it("posts the message to Resend with the API key as a bearer token", async () => {
    const fetchFn = vi.fn<Fetch>(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    const mail = createResendAdapter({
      apiKey: "re_test_key",
      from: "CRM <alerts@example.com>",
      fetch: fetchFn,
    });
    await mail.send(message);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(RESEND_URL);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer re_test_key",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "CRM <alerts@example.com>",
      to: ["member@example.com"],
      subject: "New lead: Ana (Acme)",
      html: "<p>hi</p>",
      text: "hi",
    });
  });

  it("sends the idempotency key as a header, and none when not given", async () => {
    const fetchFn = vi.fn<Fetch>(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    const mail = createResendAdapter({
      apiKey: "k",
      from: "f",
      fetch: fetchFn,
    });
    await mail.send({ ...message, idempotencyKey: "alert/job-1" });
    await mail.send(message);
    const first = new Headers(fetchFn.mock.calls[0]?.[1]?.headers);
    const second = new Headers(fetchFn.mock.calls[1]?.[1]?.headers);
    expect(first.get("idempotency-key")).toBe("alert/job-1");
    expect(second.has("idempotency-key")).toBe(false);
    expect(
      JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)),
    ).not.toHaveProperty("idempotencyKey");
  });

  it.each([400, 401, 422, 429, 500])(
    "throws HTTP_%i on a refused send",
    async (status) => {
      const mail = createResendAdapter({
        apiKey: "k",
        from: "f",
        fetch: () =>
          Promise.resolve(
            new Response('{"message":"member@example.com is invalid"}', {
              status,
            }),
          ),
      });
      const promise = mail.send(message);
      expect(await codeOf(promise)).toBe(`HTTP_${status}`);
      await promise.catch((error: Error) =>
        expect(error.message).not.toContain("member@example.com"),
      );
    },
  );

  it("throws NETWORK when Resend cannot be reached", async () => {
    const mail = createResendAdapter({
      apiKey: "k",
      from: "f",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    expect(await codeOf(mail.send(message))).toBe("NETWORK");
  });

  it("throws TIMEOUT when Resend does not answer in time", async () => {
    const hanging = vi.fn<Fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(
              init.signal?.reason ?? new DOMException("aborted", "AbortError"),
            ),
          );
        }),
    );
    const mail = createResendAdapter({
      apiKey: "k",
      from: "f",
      fetch: hanging,
      timeoutMs: 20,
    });
    expect(await codeOf(mail.send(message))).toBe("TIMEOUT");
  });
});

describe("createCaptureAdapter — bounded", () => {
  it("keeps only the last CAPTURE_LIMIT messages", async () => {
    const mail = createCaptureAdapter();
    for (let i = 0; i < CAPTURE_LIMIT + 5; i++) {
      await mail.send({ ...message, to: `m${i}@example.com` });
    }
    expect(mail.sent).toHaveLength(CAPTURE_LIMIT);
    expect(mail.sent[0]?.to).toBe("m5@example.com");
    expect(mail.sent.at(-1)?.to).toBe(`m${CAPTURE_LIMIT + 4}@example.com`);
  });
});

describe("createCaptureAdapter", () => {
  it("keeps each message instead of sending it", async () => {
    const mail = createCaptureAdapter();
    await mail.send(message);
    await mail.send({ ...message, to: "other@example.com" });
    expect(mail.sent).toEqual([
      message,
      { ...message, to: "other@example.com" },
    ]);
  });
});
