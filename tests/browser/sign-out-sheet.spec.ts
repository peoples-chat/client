// SPDX-License-Identifier: AGPL-3.0-only
// One way out (#428, UI spec U24; boards 7.9.12 and 7.9.11), in the app as main.tsx starts it: Sign out on Profile with
// the chats kept or removed as two choices in words, "Back up first" while there is no backup, and Delete my profile on
// Advanced. After whitenoise-ios Settings/SignOutForm.swift.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/428/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openProfile(page: Page, testInfo: TestInfo) {
  await page.goto(isDesktop(testInfo) ? "/" : "/?phone");
  if (isDesktop(testInfo)) {
    await page.getByTestId("rail-profile").click();
  } else {
    await toSettings(page, false);
    await page.getByTestId("settings-profile").click();
  }
  await expect(page.getByTestId("sign-out")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Sign out: keep or remove the chats, and back up first", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openProfile(page, testInfo);
  // One way out on Profile.
  await expect(page.getByTestId("delete-profile")).toHaveCount(0);
  await expect(page.getByTestId("erase-app-data")).toHaveCount(0);
  await page.getByTestId("sign-out").click();

  const sheet = page.getByTestId("leave-sheet");
  await expect(sheet.getByRole("radio")).toHaveText([
    "Keep my chats on this deviceYour profile and chats will stay on this device.",
    "Remove my chats from this deviceLeaves every chat and removes this profile from this device.",
  ]);
  await expect(page.getByTestId("keep-chats")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("backup-warning")).toContainText("This profile isn’t backed up");
  await expect(page.getByTestId("leave-confirm")).toHaveText("Sign out");
  await fits(page);
  await shot(page, "sign-out-keep", testInfo);

  await page.getByTestId("remove-chats").click();
  await expect(page.getByTestId("remove-chats")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("leave-confirm")).toHaveText("Sign out and delete data");
  await expect(page.getByTestId("leave-confirm")).toBeDisabled();
  await page.getByTestId("confirm-name").fill((await sheet.locator(".confirm-name").textContent()) ?? "");
  await expect(page.getByTestId("leave-confirm")).toBeEnabled();
  await page.getByTestId("leave-confirm").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "sign-out-remove", testInfo);

  // Back up first: the sheet goes, nothing was left, and the backup opens.
  await page.getByTestId("back-up-first").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("page-keys")).toBeVisible();
  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("save-key-file").click();
  await expect(page.getByTestId("backup-state")).toHaveText(/^Backed up on /);

  // Backed up: the sheet has no warning.
  await (isDesktop(testInfo) ? page.getByTestId("page-back") : page.getByTestId("main").getByTestId("back")).click();
  await page.getByTestId("sign-out").click();
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("backup-warning")).toHaveCount(0);
  await fits(page);
  await shot(page, "sign-out-backed-up", testInfo);
  expect(errors).toEqual([]);
});

test("Delete my profile is on Advanced, and says what it does", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openProfile(page, testInfo);
  if (!isDesktop(testInfo)) await page.getByTestId("main").getByTestId("back").click();
  await page.getByTestId("settings-advanced").click();
  const row = page.getByTestId("delete-profile");
  await expect(row).toHaveText("Delete my profileRemoves it from this device and leaves every chat");
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "advanced", testInfo);

  await row.click();
  const sheet = page.getByTestId("leave-sheet");
  await expect(sheet).toContainText("This signs you out and permanently removes this profile’s data from this device.");
  await expect(page.getByTestId("chats-choice")).toHaveCount(0);
  await expect(page.getByTestId("backup-warning")).toBeVisible();
  await fits(page);
  await shot(page, "delete-profile", testInfo);

  // "Back up first" opens the backup page within Advanced; back leads to Advanced, then to the home (#530).
  await page.getByTestId("back-up-first").click();
  await expect(page.getByTestId("page-keys")).toBeVisible();
  if (isDesktop(testInfo)) {
    await page.getByTestId("page-back").click();
    await expect(page.getByTestId("advanced")).toBeVisible();
    await expect(page.getByTestId("page-back")).toHaveCount(0);
    await expect(page.getByTestId("settings-advanced")).toHaveAttribute("aria-current", "true");
  } else {
    await page.locator('[data-testid="back"]:visible').first().click();
    await expect(page.getByTestId("advanced")).toBeVisible();
    await page.locator('[data-testid="back"]:visible').first().click();
    await expect(page.getByTestId("settings-home")).toBeVisible();
  }
  expect(errors).toEqual([]);
});
