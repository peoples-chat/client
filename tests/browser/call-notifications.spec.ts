// SPDX-License-Identifier: AGPL-3.0-only
// "Notify me about calls" on the Notifications page (board 1.8.8, design audit P3): under Calls, between the device's
// choices and Radio, on until turned off, at both widths, light and dark, over the fake back end.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1066/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Notifications: Notify me about calls, under Calls, on until turned off", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-more").click();
  await page.getByTestId("settings-notifications").click();
  const row = page.getByTestId("call-notifications");
  await expect(row).toHaveAttribute("aria-checked", "true");
  await expect(row).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Calls", exact: true })).toBeVisible();
  await expect(page.getByText("Notify me about calls")).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "notifications-calls-on", testInfo);

  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("call-notifications-error")).toHaveCount(0);
  await shot(page, "notifications-calls-off", testInfo);
});
