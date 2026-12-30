// SPDX-License-Identifier: AGPL-3.0-only
// The page above the on-screen keyboard (#929). A browser has no on-screen keyboard: the test sets what keyboard.ts sets
// when iOS shows one (keyboard.test.ts proves that part), and measures where the app, its composer and its sheets end.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

/** As keyboard.ts leaves the root while a keyboard of `height` is up. */
async function keyboard(page: Page, height: number) {
  await page.evaluate((inset) => {
    const root = document.documentElement;
    if (inset) {
      root.style.setProperty("--keyboard-inset", `${inset}px`);
      root.setAttribute("data-keyboard", "");
    } else {
      root.style.removeProperty("--keyboard-inset");
      root.removeAttribute("data-keyboard");
    }
  }, height);
}

const bottom = async (page: Page, testId: string) => {
  const box = await page.getByTestId(testId).boundingBox();
  return box ? box.y + box.height : Number.NaN;
};

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
});

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/929/${name}-${project.name}.png`, animations: "disabled" });

test("the composer and the header stay above the keyboard", async ({ page }, testInfo) => {
  const height = page.viewportSize()?.height ?? 0;
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("composer-text")).toBeVisible();
  // The line under the title comes a moment after it from a back end that is asked, and moves it.
  await expect(page.getByTestId("chat-secondary")).toBeVisible();
  const header = await page.getByTestId("chat-title").boundingBox();
  await keyboard(page, 336);
  // No safe area in a browser: the app ends where the keyboard begins.
  expect(await bottom(page, "composer-text")).toBeLessThanOrEqual(height - 336);
  expect(await page.getByTestId("chat-title").boundingBox()).toEqual(header);
  expect(await page.evaluate(() => document.querySelector(".app")?.getBoundingClientRect().bottom)).toBe(height - 336);
  await shot(page, "browser-composer-keyboard-336px", testInfo);
  await keyboard(page, 0);
  expect(await page.evaluate(() => document.querySelector(".app")?.getBoundingClientRect().bottom)).toBe(height);
});

test("a sheet ends above the keyboard, and the tab bar is under it", async ({ page }, testInfo) => {
  const height = page.viewportSize()?.height ?? 0;
  const phone = !testInfo.project.name.startsWith("desktop");
  if (phone) await expect(page.getByTestId("tabs")).toBeVisible();
  await keyboard(page, 300);
  await expect(page.getByTestId("tabs")).toHaveCount(phone ? 1 : 0);
  if (phone) await expect(page.getByTestId("tabs")).toBeHidden();
  await page.getByTestId("new-chat").click();
  const scrim = page.locator(".ui-scrim");
  await expect(scrim).toBeVisible();
  const box = await scrim.boundingBox();
  expect(box && box.y + box.height).toBe(height - 300);
  const sheet = await page.locator(".ui-modal").boundingBox();
  expect(sheet && sheet.y + sheet.height).toBeLessThanOrEqual(height - 300);
  await shot(page, "browser-sheet-keyboard-300px", testInfo);
});
