import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The CRM's look, taken from the company website (digital-system-pros.vercel.app): its typeface,
// and motion that is only ever shown to people who have not asked their system for less motion
// (WCAG 2.2 — 2.3.3 Animation from Interactions).

const css = readFileSync(join(__dirname, "globals.css"), "utf8");

// Exactly this prelude and nothing more: a media LIST (", (min-width: 1px)") would mean OR and
// turn the motion on for everyone (review), so it does not count as a motion block.
const MOTION_BLOCK =
  /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)\s*\{/i;
// Every declaration that moves something, any case, with or without a vendor prefix, plus
// smooth scrolling and Tailwind's @apply of animate-* / transition utilities (review).
const MOTION = new RegExp(
  [
    String.raw`(?<![\w-])(?:-(?:webkit|moz|ms|o)-)?(?:animation|transition|transform|translate|scale|rotate|offset|view-transition|scroll-behavior)[\w-]*\s*:`,
    String.raw`@apply[^;]*\b(?:animate-|transition)`,
  ].join("|"),
  "i",
);

/** The CSS with comments removed, so a comment can neither open nor hide a block. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The inside of every motion block (brace-matched, so nested rules stay inside). */
function motionBlocks(source: string): { inside: string; outside: string } {
  let outside = withoutComments(source);
  let inside = "";
  for (
    let match = MOTION_BLOCK.exec(outside);
    match;
    match = MOTION_BLOCK.exec(outside)
  ) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let end = open;
    for (; end < outside.length; end++) {
      if (outside[end] === "{") depth++;
      if (outside[end] === "}" && --depth === 0) break;
    }
    inside += outside.slice(open + 1, end);
    outside = outside.slice(0, match.index) + outside.slice(end + 1);
  }
  return { inside, outside };
}

describe("globals.css", () => {
  it("sets Space Grotesk as the CRM's sans typeface, inside @theme", () => {
    const theme = /@theme\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(theme).toMatch(/--font-sans:\s*var\(--font-space-grotesk\)/);
  });

  it("has motion, and keeps all of it inside a no-preference block", () => {
    const { inside, outside } = motionBlocks(css);

    // Motion really ships: keyframes and rules that use them, and control transitions.
    expect(inside).toMatch(/@keyframes\s+crm-enter/);
    expect(inside).toMatch(/animation\s*:\s*crm-enter\b/);
    expect(inside).toMatch(/transition-property\s*:/);
    expect(outside).not.toMatch(MOTION);
  });

  it("the guard itself notices motion left outside the block, however it is written", () => {
    const block =
      "@media (prefers-reduced-motion: no-preference) { a { transition: color 1s; } }";
    for (const leak of [
      "b { animation: x 1s; }",
      "b { scale: 1.05; }",
      "b { translate: 0 -2px; }",
      "b { -webkit-animation: x 1s; }",
      "b { -webkit-transition: color 1s; }",
      "b { ANIMATION: x 1s; }",
      "html { scroll-behavior: smooth; }",
      "b { @apply transition animate-spin; }",
      // The prelude's text inside a comment must not open a block that hides the next rule.
      "/* @media (prefers-reduced-motion: no-preference) */ b { animation: x 1s; }",
      // A stray brace inside a comment must not swallow the rest of the file.
      "@media (prefers-reduced-motion: no-preference) { /* { */ } b { animation: x 1s; }",
    ]) {
      expect(motionBlocks(`${block} ${leak}`).outside, leak).toMatch(MOTION);
    }
    // A media LIST is not a motion block: its motion counts as outside.
    expect(
      motionBlocks(
        "@media (prefers-reduced-motion: no-preference), (min-width: 1px) { b { animation: x 1s; } }",
      ).outside,
    ).toMatch(MOTION);
    expect(motionBlocks(block).outside).not.toMatch(MOTION);
  });
});
