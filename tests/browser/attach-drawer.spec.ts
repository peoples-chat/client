// SPDX-License-Identifier: AGPL-3.0-only
// The + as redrawn (#1006, boards 1.5.4 / 5.2.30, m-attach and m-attach-more): on a phone one row of four, Photos and videos,
// Camera, File, More, with the rest behind More; on a desktop a menu in the same order. Stickers are the smiley's alone.
// Over the fake, at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1006/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search: string) {
  await page.goto(`/tests/browser/attach/index.html?chat=Weekend%20trip${search}`);
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const plus = (page: Page) => page.getByTestId("attach-button");
const drawer = (page: Page) => page.getByTestId("attach-sheet");

test("the drawer is Photos and videos, Camera, File, asking everyone and More; More holds the rest; the desktop menu has the same order", async ({
  page,
}, testInfo) => {
  await open(page, "&phone-media&others&more");
  await plus(page).click();
  if (isDesktop(testInfo)) {
    const menu = page.getByRole("menu", { name: "Add attachment" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Photos and videos", "Camera", "File", "Ask everyone something", "Location", "Contact"]);
    await expect(menu.getByRole("menuitem", { name: "Stickers" })).toHaveCount(0);
    await shot(page, "menu", testInfo);
    await menu.getByRole("menuitem", { name: "Location" }).click();
    expect(await page.evaluate(() => window.chosen)).toBe("location");
    return;
  }
  await expect(drawer(page).locator(".attach-option")).toHaveText(["Photos and videos", "Camera", "File", "Ask everyone something", "More"]);
  // One under the other.
  const tops = await drawer(page)
    .locator(".attach-option")
    .evaluateAll((options) => options.map((option) => Math.round(option.getBoundingClientRect().top)));
  expect(tops).toEqual([...new Set(tops)].sort((a, b) => a - b));
  await shot(page, "drawer", testInfo);

  await page.getByTestId("attach-option-more").click();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
  await expect(drawer(page).locator(".attach-option")).toHaveText(["Location", "Contact"]);
  await expect(drawer(page).getByTestId("sheet-close")).toHaveCount(0);
  await shot(page, "more", testInfo);

  // The system's back steps back to the first page, and the next closes the drawer; the chat stays.
  await page.goBack();
  await expect(drawer(page).locator(".attach-option")).toHaveText(["Photos and videos", "Camera", "File", "Ask everyone something", "More"]);
  await page.getByTestId("attach-option-more").click();
  await drawer(page).getByTestId("sheet-back").click();
  await expect(page.getByRole("dialog", { name: "Send something" })).toBeVisible();
  await page.getByTestId("attach-option-poll").click();
  expect(await page.evaluate(() => window.chosen)).toBe("poll");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("with what exists today the drawer is one page with asking everyone and no More (5.2.30)", async ({ page }, testInfo) => {
  await open(page, "&phone-media&others");
  await plus(page).click();
  const names = ["Photos and videos", "Camera", "File", "Ask everyone something"];
  if (isDesktop(testInfo)) {
    await expect(page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem")).toHaveText(names);
    return;
  }
  await expect(drawer(page).locator(".attach-option")).toHaveText(names);
  await expect(page.getByTestId("attach-option-more")).toHaveCount(0);
  await shot(page, "drawer-today", testInfo);
});
