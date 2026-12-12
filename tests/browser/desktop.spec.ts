// SPDX-License-Identifier: AGPL-3.0-only
// The Desktop settings (launch at login, the tray, the download folder) over the fake back end, which is a Mac.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/251/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openDesktopPage(page: Page, testInfo: TestInfo) {
  await page.goto("/tests/browser/settings/index.html?accounts=2");
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-desktop").click();
  await expect(page.getByTestId("desktop-settings")).toBeVisible();
  await expect(page.getByTestId("close-to-tray")).toBeEnabled();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the Desktop settings start off, with Downloads", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openDesktopPage(page, testInfo);
  for (const id of ["launch-at-login", "close-to-tray", "start-in-tray", "always-ask"]) {
    await expect(page.getByTestId(id)).toHaveAttribute("aria-checked", "false");
  }
  await expect(page.getByTestId("save-folder")).toContainText("/Users/you/Downloads");
  await expect(page.getByText("Closing the window hides it. The tray icon shows your unread total and brings it back.")).toBeVisible();
  await fits(page);
  await shot(page, "desktop-settings", testInfo);
  expect(errors).toEqual([]);
});

test("the Desktop settings keep what is turned on", async ({ page }, testInfo) => {
  await openDesktopPage(page, testInfo);
  for (const id of ["launch-at-login", "close-to-tray", "start-in-tray"]) {
    await page.getByTestId(id).click();
    await expect(page.getByTestId(id)).toHaveAttribute("aria-checked", "true");
  }
  await page.getByTestId("save-folder").click();
  await expect(page.getByTestId("save-folder")).toContainText("/Users/you/Documents/Chats");
  await fits(page);
  await shot(page, "desktop-settings-on", testInfo);
});
