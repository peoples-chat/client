// SPDX-License-Identifier: AGPL-3.0-only
// The states a screen gets from the back end, with the fake told by the address what to answer.
import type { Page } from "@playwright/test";
import { expect, test } from "./either";
import { toSettings } from "./shell/toSettings";

async function openSettings(page: Page, search: string, desktop: boolean) {
  await page.goto(`/${search}`);
  await toSettings(page, desktop);
}

test("loading, failed and ready", async ({ page }, testInfo) => {
  const desktop = testInfo.project.name.startsWith("desktop");
  const shot = (state: string) =>
    page.screenshot({ path: `evidence/207/version-${state}-${testInfo.project.name}.png` });

  await openSettings(page, "?hold=appInfo", desktop);
  await expect(page.getByTestId("version-loading")).toHaveText("Loading…");
  await expect(page.getByTestId("settings-invite")).toBeVisible();
  await shot("loading");

  await openSettings(page, "?refuse=appInfo", desktop);
  await expect(page.getByRole("alert")).toHaveText("Something went wrong. Please try again.");
  const retry = page.getByTestId("version-retry");
  expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await shot("failed");

  // With the keyboard: after the profile in the rail, or the header's back button, come the profile row, its code, the
  // rows and then the button (U13, #415). The fake can pair a radio (#1031), and has other profiles to switch to (#529).
  // Advanced is the last row (#530).
  await page.getByTestId(desktop ? "rail-profile" : "back").focus();
  await expect(page.getByTestId("settings-radio")).toBeVisible();
  await expect(page.getByTestId("switch-profile")).toBeVisible();
  const pages = [
    "invite",
    "devices",
    "notifications",
    "appearance",
    "privacy",
    "storage",
    "radio",
    "desktop",
    "help",
    "advanced",
  ];
  const rows = ["settings-profile", "open-share", "switch-profile", ...pages.map((page) => `settings-${page}`)];
  for (const id of [...rows, "version-retry"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();

  await openSettings(page, "", desktop);
  await expect(page.getByTestId("version")).toHaveText("Version 0.1.0");
  // The screen covers the window to its last pixel.
  const bottom = await page.evaluate(() => document.querySelector(".shell")?.getBoundingClientRect().bottom);
  expect(bottom).toBe(page.viewportSize()?.height);
  await shot("ready");
});
