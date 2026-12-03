import "server-only";
import { z } from "zod";

// T016 — the CRM's own public address. Sign-in links point back to it, and the callback only ever
// redirects within it, so it comes from the server's settings, never from the request (a forged
// Host header must not be able to send a sign-in link anywhere else).

const appUrl = z.url({ protocol: /^https?$/ });

export function readAppUrl(): string {
  const result = appUrl.safeParse(process.env.APP_URL?.trim() || undefined);
  if (!result.success) {
    throw new Error("Invalid environment variable(s): APP_URL");
  }
  return result.data.replace(/\/+$/, "");
}
