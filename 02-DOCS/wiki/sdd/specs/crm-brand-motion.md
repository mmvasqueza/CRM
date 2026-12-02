---
type: spec
title: Spec — CRM brand typeface and motion
description: The CRM takes the company website's typeface and a calm version of its motion, shown only to people who have not asked for less motion.
tags: [sdd, spec, design]
timestamp: 2026-12-02T07:00:00Z
topic: sdd
slug: crm-brand-motion
branch: feat/crm-brand-motion
branches: [feat/crm-brand-motion]
status: approved (owner's request, 2026-12-02)
---

# Spec — CRM brand typeface and motion

> Slug: `crm-brand-motion` · Status: approved by the owner's request · Created: 2026-12-02 ·
> Feature document: [ftd/crm-brand-motion](../../ftd/crm-brand-motion.md)

Owner's request (verbatim): "Apply the same letter type from web site
digital-system-pros.vercel.app in the CRM and apply dinamic motion in the frontend". Branch choice
(owner, 2026-12-02): a new branch on top of `feat/lead-inbox-intake`, draft PR into it — the CRM
screens exist only there, so this branch also carries that branch's (separately reviewed) work.

## Problem & why

The CRM and the company website look like two different companies: the website uses Space Grotesk
and moves; the CRM uses the system font and is static. The team moves between the two all day.

## Cost of not building it

The CRM keeps a generic look that does not match the brand the clients see; nothing breaks.

## The cheapest alternative

Load the font from Google Fonts with a `<link>` tag and add a few hover colours. Rejected: every
visitor's browser would contact Google (privacy), and colour-only hovers are not the motion asked for.

## Goals

- The website's typeface on every CRM screen.
- Short, calm motion on page load, table rows, result messages and controls.

## Non-goals / out of scope

- The colour palette (indigo → the website's blue #0a5aee): proposed to the owner, not approved.
- The website's particle canvas and scroll parallax: wrong for a screen read for hours.
- A dark theme for the CRM.

## Users & context

Admins and sales members of the team, at a desk or on a phone, reading lead lists for long periods.

## What the user can do

Nothing new: every CRM screen works exactly as before.

## What result they get

The CRM reads in Space Grotesk, and its screens settle in gently: page blocks and table rows rise
in, result messages slide in, controls answer the pointer — using the website's own easing curves.

## What it must respect

- People who ask their system for less motion get none (WCAG 2.2 — 2.3.3).
- No visitor's browser contacts Google or any third party for the font (self-hosted).
- No content can stay hidden: every animation ends fully visible.
- Motion is short (≤ 0.6 s) and small: a work tool, not a show.

## How it proves it

`layout.test.tsx` (font wiring), `globals.test.ts` (typeface inside `@theme`; every animation,
transition, transform, smooth scroll or `@apply` motion only inside an exact
`prefers-reduced-motion: no-preference` block, with a self-test of the guard), the whole suite,
the build, and a three-lens review (ledger `crm-brand-motion/F1`).

## Behaviour

- The root layout loads Space Grotesk through `next/font` (self-hosted at build time) and exposes
  it as the CSS variable the Tailwind theme uses for all sans text.
- Under `prefers-reduced-motion: no-preference` only: page blocks rise in (360 ms, staggered),
  table rows follow (320 ms, capped stagger), `role=status`/`role=alert` messages slide in
  (240 ms), links/buttons/fields transition colours and shadows (160 ms), buttons press slightly.

## Acceptance criteria

1. Given any CRM page, When it renders, Then its text uses Space Grotesk, loaded from the CRM's own
   origin.
2. Given a person whose system asks for reduced motion, When any CRM page loads or they use a
   control, Then nothing animates or transitions.
3. Given anyone else, When a page loads, Then its blocks and table rows rise in within about 0.6 s
   and end fully visible; result messages slide in; buttons give hover/press feedback.

## Points to clarify

- **suposición tomada** (review-after) — building needs network access once to download the font
  (accepted, ledger L270). If a build host is ever offline, switch to `next/font/local` with the
  font file committed.
- Open: whether to adopt the website's palette too (owner's decision).

## Revisions

- 2026-12-02 — created from the owner's request; reviewed by three lenses (L267–L275).
