// T016 — what the sign-in screens say. Every refusal uses the same sentence, and asking for a link
// gets the same answer whoever asks, so the CRM never reveals whether an email is a member
// (spec: "generic refusal that does not reveal whether the email exists").

export const SIGN_IN_REFUSED =
  "We could not sign you in. Ask an admin for an invitation.";

export const LINK_REQUESTED =
  "If this email belongs to an invited member, a sign-in link is on its way. Check your inbox.";

export const EMAIL_INVALID = "Enter a valid email address.";

export const SIGN_IN_UNAVAILABLE =
  "Sign-in is unavailable right now. Please try again in a few minutes.";

export interface SignInState {
  readonly status: "idle" | "sent" | "invalid" | "error";
  readonly message: string;
}
