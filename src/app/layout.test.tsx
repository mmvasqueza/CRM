import { describe, expect, it, vi } from "vitest";
import RootLayout, { metadata } from "./layout";

// next/font is compiled by Next itself; here it stands in with the shape it gives back.
const font = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("next/font/google", () => ({
  Space_Grotesk: (options: unknown) => {
    font.calls.push(options);
    return { className: "sg-class", variable: "sg-variable" };
  },
}));

describe("RootLayout", () => {
  it("uses the website's typeface, Space Grotesk, self-hosted with swap", () => {
    const tree = RootLayout({ children: <p>page</p> } as LayoutProps<"/">);

    expect(font.calls).toEqual([
      {
        subsets: ["latin"],
        display: "swap",
        variable: "--font-space-grotesk",
      },
    ]);
    expect(tree.props.className).toBe("sg-variable");
  });

  it("wraps the page in an English document body", () => {
    const child = <p>page</p>;

    const tree = RootLayout({ children: child } as LayoutProps<"/">);

    expect(tree.type).toBe("html");
    expect(tree.props.lang).toBe("en");
    expect(tree.props.children.type).toBe("body");
    expect(tree.props.children.props.children).toBe(child);
  });

  it("names the app in the browser tab", () => {
    expect(metadata.title).toBe("CRM — Digital System Pros");
  });
});
