// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/222/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search: string) {
  await page.goto(`/tests/browser/messages/index.html?${search}`);
  await page.getByTestId("open-chat").click();
}

const scrollTo = (page: Page, testId: string, at = 0) =>
  page.getByTestId(testId).nth(at).evaluate((element) => element.scrollIntoView({ block: "center" }));
const pressed = (page: Page) => page.evaluate(() => window.pressed);

/** Nothing is wider than its bubble, and no bubble than the screen. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  // Only the messages scroll, not what they are in.
  expect(
    await page.evaluate(() => {
      const frame = document.querySelector("[data-testid=timeline]");
      return frame && frame.scrollHeight <= frame.clientHeight;
    }),
  ).toBe(true);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".timeline-row *")].filter((element) => {
      const bubble = element.closest(".timeline-row")?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const hidden = element.closest(".ui-visually-hidden");
      return bubble && !hidden && (box.right > bubble.right + 1 || box.left < bubble.left - 1);
    }).length,
  );
  expect(wide).toBe(0);
}

test("draws Markdown, mentions and moments", async ({ page }, testInfo) => {
  await open(page, "set=markdown");
  await expect(page.getByTestId("md-time")).toHaveText([/^Friday, March 6, 2026 at 6:30/, /^in 4 days/]);
  await expect(page.getByText("@Ben").first()).toBeVisible();
  await fits(page);
  await shot(page, "markdown-end", testInfo);
  await scrollTo(page, "md-quote");
  await shot(page, "markdown", testInfo);
});

test("asks before a link opens", async ({ page }, testInfo) => {
  await open(page, "set=markdown");
  const link = page.getByRole("link", { name: "the plan" });
  await link.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByTestId("link-sheet");
  await expect(sheet).toContainText("This link opens example.com:");
  await expect(page.getByTestId("link-url")).toHaveText("https://example.com/plan");
  await shot(page, "link", testInfo);
  expect(await pressed(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(link).toBeFocused();
  await link.click();
  await page.getByTestId("open-link").click();
  expect(await pressed(page)).toEqual(["external https://example.com/plan"]);
});

test("draws every state of a message", async ({ page }, testInfo) => {
  await open(page, "set=states");
  await expect(page.getByTestId("attachment").first()).toBeVisible();
  await fits(page);
  await shot(page, "states-end", testInfo);
  await scrollTo(page, "deleted", 1);
  await shot(page, "states-middle", testInfo);
  await scrollTo(page, "system-row");
  await shot(page, "states", testInfo);
  await expect(page.getByTestId("system-row")).toHaveCount(2);
  await expect(page.getByText("Everybody was removed")).toHaveCount(0);
});

test("shows the event of another app", async ({ page }, testInfo) => {
  await open(page, "set=states");
  await page.getByTestId("unsupported-event").click();
  await expect(page.getByTestId("event-json")).toContainText('"kind": 4242');
  await expect(page.getByTestId("event-sheet")).toContainText("Chess: 1. e4");
  await shot(page, "event", testInfo);
});

test("leads to what is done with a message", async ({ page }) => {
  await open(page, "set=states");
  for (const id of ["failed-notice", "edited", "reactions"]) await page.getByTestId(id).last().click();
  await page.getByTestId("sender").last().click();
  expect((await pressed(page)).map((what) => what.split(" ")[0])).toEqual(["failed", "edits", "reactions", "profile"]);
});

test("draws a quote that leads to its message", async ({ page }, testInfo) => {
  await open(page, "set=none");
  await expect(page.getByTestId("quote")).toBeVisible();
  await fits(page);
  await shot(page, "quote", testInfo);
  await page.getByTestId("quote").click();
});

test("folds long messages and opens very long ones", async ({ page }, testInfo) => {
  await open(page, "set=long");
  await expect(page.getByTestId("read-more")).toHaveCount(2);
  await fits(page);
  await scrollTo(page, "read-more");
  await shot(page, "long", testInfo);
  await page.getByTestId("read-more").first().click();
  await expect(page.getByText("Line 20 of a long story")).toBeAttached();
  await page.getByTestId("read-more").last().click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await shot(page, "reader", testInfo);
});

test("draws a chat of two without names", async ({ page }, testInfo) => {
  await open(page, "chat=Ana&set=none");
  await expect(page.getByTestId("bubble").first()).toBeVisible();
  await expect(page.getByTestId("sender")).toHaveCount(0);
  await shot(page, "direct", testInfo);
});

for (const [state, search] of [
  ["loading", "hold=openConversationWindow"],
  ["error", "fail=openConversationWindow:StorageBusy"],
  ["empty", "chat=Choir&set=none"],
] as const) {
  test(`has the timeline's ${state} state`, async ({ page }, testInfo) => {
    await open(page, search);
    await expect(page.getByTestId("timeline")).toBeVisible();
    await shot(page, state, testInfo);
    await expect(page.getByTestId("bubble")).toHaveCount(0);
  });
}

// What a reader can tell apart: text on its bubble, in both themes.
for (const set of ["markdown", "states"]) test(`has enough contrast: ${set}`, async ({ page }) => {
  await open(page, `set=${set}`);
  await expect(page.getByTestId("quote")).toBeAttached();
  const low = await page.evaluate(() => {
    /** Red, green and blue to 255, and how opaque. */
    const channels = (color: string) => {
      const [r = 0, g = 0, b = 0, alpha = 1] = (color.match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
      const scale = color.startsWith("color(") ? 255 : 1;
      return [r * scale, g * scale, b * scale, alpha];
    };
    const luminance = ([r = 0, g = 0, b = 0]: number[]) =>
      [r, g, b]
        .map((value) => value / 255)
        .slice(0, 3)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
        .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
    /** The fills behind it, one over the other. */
    const solid = (element: Element | null): number[] => {
      if (!element) return [255, 255, 255];
      // Paper and ink lie in a ::before (src/styles/print.css).
      const before = getComputedStyle(element, "::before");
      const own = channels(getComputedStyle(element).backgroundColor);
      const fill = before.content !== "none" && before.zIndex === "-1" ? channels(before.backgroundColor) : own;
      const alpha = fill[3] ?? 1;
      if (alpha === 1) return fill;
      const below = solid(element.parentElement);
      return [0, 1, 2].map((index) => (fill[index] ?? 0) * alpha + (below[index] ?? 0) * (1 - alpha));
    };
    return [...document.querySelectorAll(".message-bubble *")]
      .filter((element) => [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()))
      .filter((element) => {
        const [one, other] = [luminance(channels(getComputedStyle(element).color)), luminance(solid(element))];
        return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05) < 4.5;
      })
      .map((element) => `${element.className}: ${element.textContent}`);
  });
  expect(low).toEqual([]);
});
