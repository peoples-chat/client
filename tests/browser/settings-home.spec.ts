// SPDX-License-Identifier: AGPL-3.0-only
// The settings home, the profile and More settings as the revised boards 1.8.1, 1.8.2, 2.1.1 and 2.1.8 (#1001), at both
// widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1001/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openSettings(page: Page, testInfo: TestInfo) {
  await page.goto("/tests/browser/settings/index.html?accounts=1");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await expect(page.getByTestId("settings-appearance")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the home: the profile row, the QR icon, and More settings", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  const rows = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button");
  // The browser is no phone system, so "Desktop" is there at both widths; d-settings draws one line a row. The fake back
  // end is a computer that can pair a radio over USB, so "Radio" is there too (#1031).
  await expect(rows).toHaveText([
    "Linked devices",
    "Radio",
    "Appearance",
    // Blocked is Privacy's first row (#1005).
    "Privacy",
    "Desktop",
    "Help",
    isDesktop(testInfo) ? "More settings" : "More settingsNotifications, storage, advanced",
  ]);
  await expect(page.getByTestId("settings-account")).toHaveCount(0);
  await fits(page);
  await shot(page, "home", testInfo);

  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("add-here")).toBeVisible();
  await shot(page, "home-code", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("open-share")).toBeFocused();

  await page.getByTestId("settings-profile").click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
});

test("the profile: its code card, then Back up your profile, Sign out and Delete profile", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-profile").click();
  const profile = page.getByTestId("page-profile");
  await expect(profile.getByTestId("profile-account-rows").getByRole("button")).toHaveText([
    "Back up your profileNot backed up yet. Your profile key is only on this device.",
    "Sign out",
    "Delete profileRemoves your profile and leaves every chat",
  ]);
  await profile.getByTestId("profile-key").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "profile", testInfo);

  await profile.getByTestId("profile-key").click();
  // The export itself, one tap from the profile (5.1.l).
  await expect(page.getByTestId("page-keys").getByTestId("key-export")).toBeVisible();
  await shot(page, "profile-key", testInfo);
  // Back leads to the profile, where its row is.
  await page.getByTestId(isDesktop(testInfo) ? "page-back" : "back").last().click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
});

test("More settings: Notifications and storage, then Advanced with Erase last", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-more").click();
  const more = page.getByTestId("more-settings");
  await expect(more.getByRole("heading", { name: "Advanced" })).toBeVisible();
  await expect(more.getByRole("button")).toHaveText([
    "Notifications",
    "Chats and storage",
    "Relays and serversThe servers that carry your messages",
    "Quarantined groups",
    "Developer tools",
    /^Erase app data/,
  ]);
  await fits(page);
  await shot(page, "more", testInfo);

  await more.getByTestId("settings-relays").click();
  await expect(page.getByTestId("page-relays")).toBeVisible();
  if (isDesktop(testInfo)) {
    // The list keeps More settings chosen, and the page has its way back.
    await expect(page.getByTestId("settings-more")).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("page-back")).toBeVisible();
  }
  await shot(page, "more-relays", testInfo);
  await page.getByTestId(isDesktop(testInfo) ? "page-back" : "back").last().click();
  await expect(page.getByTestId("more-settings")).toBeVisible();
});

test("the browser's back goes through More settings on a phone", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a phone's stack");
  await openSettings(page, testInfo);
  await page.getByTestId("settings-more").click();
  await page.getByTestId("settings-notifications").click();
  await expect(page.getByTestId("page-notifications")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("more-settings")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("settings-home")).toBeVisible();
});
