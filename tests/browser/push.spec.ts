// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import { stopClock } from "./clock";

test("a failed push registration is told, and nothing else changes", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto("/tests/browser/push/index.html");
  await expect(page.getByTestId("shell")).toBeVisible();
  // The toast goes after four seconds, and all of this is about it.
  await stopClock(page);
  await page.evaluate(() => window.dispatchEvent(new Event("test:registration-failed")));
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Push registration failed");
  await expect(toast).toContainText("We'll keep trying in the background.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await page.screenshot({ path: `evidence/256/registration-failed-${testInfo.project.name}.png`, animations: "disabled" });
});
