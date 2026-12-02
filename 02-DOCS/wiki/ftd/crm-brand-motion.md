---
author: Marcelo Vasquez
branch: feat/crm-brand-motion
status: in-progress
---
# CRM brand typeface and motion

## Intent

The CRM should feel like the company website (digital-system-pros.vercel.app): same typeface and
the same kind of motion. Owner's request, 2026-12-02: "Apply the same letter type from web site
digital-system-pros.vercel.app in the CRM and apply dinamic motion in the frontend".

## Scope

- In: Space Grotesk (the website's only typeface) as the CRM's sans font, self-hosted by
  `next/font`; short entrance motion for page blocks, table rows and result messages; pointer
  feedback on controls, using the website's two easing curves. All motion only under
  `prefers-reduced-motion: no-preference` (WCAG 2.2 — 2.3.3).
- Out: the colour palette (indigo → the website's core blue #0a5aee) — proposed, not yet approved;
  the website's particle canvas and scroll parallax — wrong for a work tool read for hours.
- Branch from `feat/lead-inbox-intake` (owner's choice): the CRM screens exist only there.

## Checklist

- [x] Root layout loads Space Grotesk with `display: swap` and exposes `--font-space-grotesk` —
      proof: `layout.test.tsx` (failed first, then passed).
- [x] `globals.css` sets it as `--font-sans` and keeps every animation, transition and transform
      inside the no-preference block — proof: `globals.test.ts` (failed first, then passed; a
      third test shows the guard catches motion left outside).
- [x] Build, typecheck, lint, format — proof: `pnpm build` downloads and bundles the font.
- [x] Whole suite green — proof: 660/660, coverage 97.62 % (clean database).
- [x] Review: file tier 1, but the branch seal is tier 2, so all three lenses ran
      (correctness, security, tests) — ledger `crm-brand-motion/F1`, L267–L275: 7 fixed,
      2 intentional (L270 build-time font download; L271 `transform` in the transition list).
- [ ] Commit, push, draft PR into `feat/lead-inbox-intake`.

## Evidence

- RED: 3 failed (font not set, no motion block, layout not calling `Space_Grotesk`).
- GREEN: 6/6 in `layout.test.tsx` + `globals.test.ts`; `pnpm build` ✓ (9 routes).
- Guard hardened after the tests lens: comments stripped, exact prelude only (a media list
  counts as outside), any case, vendor prefixes, `scroll-behavior`, `@apply` utilities; the
  self-test covers each. Mutants on the real stylesheet — vendor prefix, media list, commented
  prelude, upper case, all animation rules removed — each turn the suite red (5/5 killed).
- Whole suite 660/660 needs the database without the demo admin: with it, 12 members tests
  failed (last-admin rule); removing the demo data made them pass (38/38) — environment, not code.
- This document was written after the first change, not before (recorded honestly).

## Next

Seal, commit, push, open the draft PR (needs `gh auth login`, or the compare link).
