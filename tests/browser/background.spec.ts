// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";
import { stopClock } from "./clock";

const shot = (name: string, project: string) => `evidence/253/${name}-${project}.png`;

test("on Android the connection is on at first, and turning it off and on is told", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto("/tests/browser/background/index.html");
  const row = page.getByTestId("keep-connected");
  await expect(row).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Keep connected in the background")).toBeVisible();
  await expect(page.getByText("Keep checking for new messages while peoples.chat is in the background.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await page.screenshot({ path: shot("keep-connected-on", testInfo.project.name), animations: "disabled" });

  await stopClock(page);
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("toast")).toContainText("Background connection disabled");
  await page.screenshot({ path: shot("keep-connected-off", testInfo.project.name), animations: "disabled" });

  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("toast")).toContainText("Background connection enabled");
});

test("a service Android refuses is told, and the switch stays off", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto("/tests/browser/background/index.html?blocked");
  const row = page.getByTestId("keep-connected");
  await expect(row).toHaveAttribute("aria-checked", "true");
  await stopClock(page);
  // Turning it off works; turning it on again is refused at once.
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "false");
  await row.click();
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Couldn't keep connected");
  await expect(toast).toContainText("Android blocked the foreground service start.");
  await expect(row).toHaveAttribute("aria-checked", "false");
  // The service refused later, after a start Android took: the same words.
  await page.evaluate(() => window.dispatchEvent(new Event("test:start-rejected")));
  await expect(toast).toContainText("Couldn't keep connected");
  await expect(toast).toContainText("Android blocked the foreground service start.");
  await page.screenshot({ path: shot("keep-connected-blocked", testInfo.project.name), animations: "disabled" });
});

test("an iPhone has no background connection, and shows no switch", async ({ page }) => {
  await page.goto("/tests/browser/background/index.html?system=ios");
  await expect(page.getByTestId("settings")).toBeVisible();
  await expect(page.getByText("Messages")).toBeVisible();
  await expect(page.getByTestId("keep-connected")).toHaveCount(0);
});
