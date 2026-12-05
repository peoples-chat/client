// SPDX-License-Identifier: AGPL-3.0-only
// The radio switches of the settings (#1046, design audit P22): "A contact comes within radio range" on Notifications
// (board 1.8.8) and "Share my radio address" on Privacy (board 1.8.9), at both widths, light and dark, over the fake back
// end's radio.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1046/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openSettings(page: Page, testInfo: TestInfo) {
  await page.goto("/tests/browser/settings/index.html?accounts=1");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Notifications: A contact comes within radio range, off until turned on", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-more").click();
  await page.getByTestId("settings-notifications").click();
  const row = page.getByTestId("radio-in-range");
  await expect(row).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("A contact comes within radio range")).toBeVisible();
  await expect(page.getByText("Only while the internet is down")).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "notifications-off", testInfo);

  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "true");
  await shot(page, "notifications-on", testInfo);
});

test("Privacy: Share my radio address, on until turned off", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-privacy").click();
  const row = page.getByTestId("radio-sharing");
  await expect(row).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Share my radio address")).toBeVisible();
  await expect(page.getByText("With direct contacts only")).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "privacy-on", testInfo);

  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "false");
  await shot(page, "privacy-off", testInfo);
});
