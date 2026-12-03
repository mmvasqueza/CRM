import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  createTestUser,
  removeTestData,
  type TestUser,
} from "../tests/support/auth";
import { testAdminClient } from "../tests/support/local-supabase";
import { postEnquiry, sidewaysOverflow, signIn } from "./support/app";

// T024 — accessibility (AC19, constitution: WCAG 2.2 AA). Every CRM screen: zero axe violations,
// every action reachable with the keyboard alone and showing where focus is, and usable on a
// 360 px phone without sideways scrolling. Run with reduced motion, so a fading entrance never
// skews a contrast measurement.

const DOMAIN = "t024-a11y.example.com";
// WCAG 2.2 AA plus axe's best practices (landmarks, heading order…): "zero axe violations" in
// the literal sense (review L-T024).
const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
  "best-practice",
];
let admin: TestUser;
let leadId: string;

test.beforeAll(async ({ request }) => {
  admin = await createTestUser(DOMAIN, "admin");
  await createTestUser(DOMAIN, "sales");
  const email = `ana.lopez@${DOMAIN}`;
  expect(
    await postEnquiry(request, {
      name: "Ana López",
      company: "Ferretería López",
      email,
      phone: "+505 8888 0000",
      companySize: "pequena",
      service: "gestion",
      challenge: "Llevamos el inventario en papel.\nQueremos un sistema.",
    }),
  ).toBe(201);
  const { data, error } = await testAdminClient()
    .from("leads")
    .select("id")
    .eq("email_normalized", email)
    .single();
  if (error) throw new Error(`test setup failed: ${error.code}`);
  leadId = data.id as string;
});

test.afterAll(async () => {
  await removeTestData(DOMAIN);
});

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly signedIn: boolean;
  /** The page's own heading: proves the screen itself loaded (not a redirect to sign-in). */
  readonly heading: string;
}

const screens = (): Screen[] => [
  { name: "sign-in", path: "/login", signedIn: false, heading: "Sign in" },
  { name: "lead list", path: "/leads", signedIn: true, heading: "Leads" },
  {
    name: "lead detail",
    path: `/leads/${leadId}`,
    signedIn: true,
    heading: "Ana López",
  },
  { name: "members", path: "/members", signedIn: true, heading: "Members" },
  { name: "alerts", path: "/alerts", signedIn: true, heading: "Alerts" },
];

async function open(page: Page, screen: Screen): Promise<void> {
  if (screen.signedIn) await signIn(page.context(), admin.email);
  await page.goto(screen.path);
  // The screen itself, signed in — a failed session would land on /login (review L-T024).
  await expect(page).toHaveURL(new RegExp(`${screen.path}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: screen.heading }),
  ).toBeVisible();
  // Nothing still arriving: a control that renders late is swept too.
  await page.waitForLoadState("networkidle");
}

const CONTROLS =
  "a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])";

/**
 * Tabs through the page, marking each element focus lands on (data-e2e-tab), until focus comes
 * back to an element already visited or leaves the page. Focus counts as shown only when the
 * outline or the shadow differs from the same control at rest (a decorative shadow is no focus
 * ring). Returns the controls whose focus is not drawn.
 */
async function tabThrough(page: Page): Promise<string[]> {
  await page.evaluate((selector) => {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const style = getComputedStyle(el);
      el.dataset.e2eRest = `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}|${style.boxShadow}`;
    }
  }, CONTROLS);
  const notShown: string[] = [];
  await page.locator("body").focus();
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate((order) => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el.dataset.e2eTab) return "end";
      el.dataset.e2eTab = String(order);
      const style = getComputedStyle(el);
      const [restOutline, restShadow] = (el.dataset.e2eRest ?? "|").split("|");
      const outline = `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
      const outlineShown =
        style.outlineStyle !== "none" &&
        parseFloat(style.outlineWidth) > 0 &&
        outline !== restOutline;
      const ringShown =
        style.boxShadow !== "none" && style.boxShadow !== restShadow;
      return outlineShown || ringShown
        ? "shown"
        : `${el.tagName} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
    }, i);
    if (stop === "end") break;
    if (stop !== "shown") notShown.push(stop);
  }
  return notShown;
}

/**
 * Every visible control that Tab never reached — including any taken out of the tab order with
 * tabIndex=-1 (a keyboard user could never use it; review L-T024).
 */
async function unreached(page: Page): Promise<string[]> {
  return page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((el) => el.getClientRects().length > 0 && !el.dataset.e2eTab)
        .map(
          (el) =>
            `${el.tagName} "${(el.textContent ?? "").trim().slice(0, 40)}"`,
        ),
    CONTROLS,
  );
}

for (const index of [0, 1, 2, 3, 4]) {
  test.describe(`screen ${index}`, () => {
    test("has no WCAG 2.2 AA violations (axe)", async ({ page }) => {
      const screen = screens()[index]!;
      await open(page, screen);

      const { violations } = await new AxeBuilder({ page })
        .withTags(AXE_TAGS)
        .analyze();

      expect(
        violations.map((v) => `${screen.name}: ${v.id} (${v.nodes.length})`),
      ).toEqual([]);
    });

    test("can be used with the keyboard alone, always showing where focus is", async ({
      page,
    }) => {
      const screen = screens()[index]!;
      await open(page, screen);

      const focusNotShown = await tabThrough(page);

      expect(
        await unreached(page),
        `${screen.name}: controls Tab never reaches`,
      ).toEqual([]);
      expect(focusNotShown, `${screen.name}: focus not shown`).toEqual([]);
    });

    test("fits a 360 px phone without sideways scrolling", async ({ page }) => {
      const screen = screens()[index]!;
      await page.setViewportSize({ width: 360, height: 800 });
      await open(page, screen);

      expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
      // And still nothing for axe at phone width (e.g. a scroll area keyboard users can't reach).
      const { violations } = await new AxeBuilder({ page })
        .withTags(AXE_TAGS)
        .analyze();
      expect(
        violations.map(
          (v) => `${screen.name} @360: ${v.id} (${v.nodes.length})`,
        ),
      ).toEqual([]);
    });
  });
}
