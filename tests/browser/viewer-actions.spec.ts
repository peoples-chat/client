// SPDX-License-Identifier: AGPL-3.0-only
// #1058: Forward in the media viewer's bar, Delete and Forward in the viewer opened from the media library, and no Block in
// the message menu (1.5.3, 1.5.5), over the fake, at both widths, light and dark.
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1058/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const isPhone = ({ project }: TestInfo) => project.name.startsWith("phone");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

const labels = (viewer: Locator) =>
  viewer.locator(".viewer-actions button[aria-label]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));

async function view(page: Page, tile: Locator) {
  await tile.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await tile.click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  return viewer;
}

test("the conversation's viewer: Forward first in the bar, and it opens the forward sheet", async ({ page }, testInfo) => {
  await page.goto(`/tests/browser/media/index.html?${isPhone(testInfo) ? "phone" : ""}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
  const tile = page
    .locator("[data-message-id]")
    .filter({ has: page.locator("[data-testid=media]") })
    .first()
    .getByTestId("media-tile")
    .first();
  const viewer = await view(page, tile);
  const save = isPhone(testInfo) ? "Save to phone" : "Save";
  await expect.poll(() => labels(viewer)).toEqual(["Forward", save, "Delete"]);
  await fits(page);
  await shot(page, "viewer-bar", testInfo);

  await viewer.getByTestId("viewer-forward").click();
  await expect(viewer).toHaveCount(0);
  const sheet = page.getByTestId("forward-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("forward-chat").first()).toBeVisible();
  await fits(page);
  await shot(page, "viewer-forward-sheet", testInfo);
});

test("the library's viewer has Forward and Delete, and what is deleted on this device leaves the library", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/search/index.html?media");
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
  await page.getByRole("button", { name: "View shared media" }).click();
  const pictures = page.locator(".shared-media-tile").filter({ has: page.locator("img") });
  await expect(pictures).toHaveCount(7);

  const viewer = await view(page, pictures.first());
  await expect.poll(() => labels(viewer)).toEqual(["Forward", "Save", "Delete"]);
  await fits(page);
  await shot(page, "library-viewer", testInfo);

  await viewer.getByTestId("viewer-delete").click();
  await expect(viewer).toHaveCount(0);
  const sheet = page.getByTestId("delete-message");
  await expect(sheet).toBeVisible();
  await fits(page);
  await shot(page, "library-delete-sheet", testInfo);
  await sheet.getByTestId("delete-for-me").click();
  await expect(sheet).toHaveCount(0);
  await expect(pictures).toHaveCount(6);

  const next = await view(page, pictures.first());
  await next.getByTestId("viewer-forward").click();
  await expect(next).toHaveCount(0);
  await expect(page.getByTestId("forward-sheet")).toBeVisible();
  await fits(page);
  await shot(page, "library-forward-sheet", testInfo);
});

test("the message menu has Report and no Block (5.2.s)", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  const message = page.getByTestId("timeline-row").filter({ hasText: "The next one is on Friday" });
  await expect(message).toBeInViewport();
  await message.getByTestId("bubble").click({ button: "right" });
  const menu = page.getByTestId("action-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("action-report")).toBeVisible();
  await expect(menu.getByTestId("action-block")).toHaveCount(0);
  await fits(page);
  await shot(page, "menu-without-block", testInfo);
});
