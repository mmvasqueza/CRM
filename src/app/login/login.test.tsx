import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// T016 — the sign-in page: one labelled email field, the answer announced to screen readers, and
// the generic refusal when the callback sent the person back (WCAG 2.2 AA, AC15).

vi.mock("@/features/auth/actions", () => ({
  requestSignInLinkAction: vi.fn(),
}));

describe("LoginForm", () => {
  it("has a labelled, required email field and a submit button", async () => {
    const { LoginForm } = await import("./LoginForm");
    render(<LoginForm />);
    const field = screen.getByLabelText("Email");
    expect(field).toHaveAttribute("type", "email");
    expect(field).toHaveAttribute("name", "email");
    expect(field).toBeRequired();
    expect(field).toHaveAttribute("autocomplete", "email");
    expect(
      screen.getByRole("button", { name: "Email me a sign-in link" }),
    ).toBeInTheDocument();
    // The answer area exists from the start, so screen readers announce it when it fills.
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

describe("Login page", () => {
  it("shows the generic refusal when sent back by the callback", async () => {
    const { default: LoginPage } = await import("./page");
    render(
      await LoginPage({ searchParams: Promise.resolve({ error: "refused" }) }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not sign you in. Ask an admin for an invitation.",
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeInTheDocument();
  });

  it.each([{}, { error: "something-else" }, { error: ["refused", "x"] }])(
    "shows no refusal for %j",
    async (params) => {
      const { default: LoginPage } = await import("./page");
      render(await LoginPage({ searchParams: Promise.resolve(params) }));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
