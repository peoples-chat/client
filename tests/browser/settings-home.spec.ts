// SPDX-License-Identifier: AGPL-3.0-only
// The settings home (UI spec U13, #415; boards 7.9.1, 7.9.11 and 7.9.13), with Advanced as its last row (#530), at both
// widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/530/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openSettings(page: Page, testInfo: TestInfo, accounts = 1) {
  await page.goto(`/tests/browser/settings/index.html?accounts=${accounts}`);
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("settings-appearance")).toBeVisible();
}

const back = (page: Page, testInfo: TestInfo) =>
  page.getByTestId(isDesktop(testInfo) ? "page-back" : "back").last().click();

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the home: the profile row, Invite people first, then the everyday pages", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  const rows = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button");
  // The browser is no phone system, so "Desktop" is there at both widths, as the ninth row; d-settings draws one line a
  // row. The fake back end is a computer that can pair a radio over USB, so "Radio" is there too (#1031). Advanced is the
  // last, after Help, with its hint at both widths (#530).
  await expect(rows).toHaveText([
    "Invite people",
    "Linked devices",
    "Notifications",
    "Appearance",
    "Privacy",
    "Chats and storage",
    "Radio",
    "Desktop",
    "Help",
    "AdvancedMost people never need to change these.",
  ]);
  await expect(rows.last()).toHaveAttribute("data-testid", "settings-advanced");
  for (const gone of ["settings-more", "add-profile", "switch-profile"]) await expect(page.getByTestId(gone)).toHaveCount(0);
  await fits(page);
  await shot(page, "home", testInfo);

  // "Invite people" makes a new one-time invite (#393): its dialog on a computer, the share sheet on a phone.
  if (isDesktop(testInfo)) {
    await page.getByTestId("settings-invite").click();
    await expect(page.getByTestId("invite-dialog").getByTestId("invite-link")).toBeVisible();
    await shot(page, "invite", testInfo);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("invite-dialog")).toHaveCount(0);
  }

  await page.getByTestId("open-share").click();
  await expect(page.getByTestId("add-here")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("open-share")).toBeFocused();

  await page.getByTestId("settings-profile").click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
});

// Back up your profile stays on the profile (#410, U8); Delete is on Advanced (U13).
test("the profile: its code card, then Back up your profile and Sign out", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-profile").click();
  const profile = page.getByTestId("page-profile");
  await expect(profile.getByTestId("profile-account-rows").getByRole("button")).toHaveText([
    "Back up your profileNot backed up yet. Your profile key is only on this device.",
    "Sign out",
  ]);
  await fits(page);
  await shot(page, "profile", testInfo);

  await profile.getByTestId("profile-key").click();
  await expect(page.getByTestId("page-keys").getByTestId("key-export")).toBeVisible();
  // Back leads to the profile, where its row is.
  await back(page, testInfo);
  await expect(page.getByTestId("page-profile")).toBeVisible();
});

test("Privacy has no Advanced row (#530)", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-privacy").click();
  const privacy = page.getByTestId("privacy");
  await expect(privacy).toBeVisible();
  await expect(privacy.getByTestId("settings-advanced")).toHaveCount(0);
  await expect(privacy.getByText("Advanced")).toHaveCount(0);
  await fits(page);
  await shot(page, "privacy", testInfo);
});

test("the home ends with Advanced, which holds the rest, each row with one line", async ({ page }, testInfo) => {
  await openSettings(page, testInfo, 3);
  const advancedRow = page.getByTestId("settings-advanced");
  await expect(advancedRow).toHaveText("AdvancedMost people never need to change these.");
  await advancedRow.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "home-end", testInfo);

  await advancedRow.click();
  const advanced = page.getByTestId("advanced");
  await expect(advanced.getByRole("button")).toHaveText([
    "Relays and serversThe servers that carry your messages",
    "Profile key and IDSee your public ID",
    "Other profilesAstrid Holm, Jonas Kjær",
    "Chats that could not be openedGroups this device couldn’t read, to try again",
    "Developer toolsChecks for finding faults",
    "Delete my profileRemoves it from this device and leaves every chat",
    /^Erase everythingSigns out every profile/,
  ]);
  if (isDesktop(testInfo)) {
    // The list has Advanced chosen; a row of the home has no way back above its title.
    await expect(advancedRow).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("page-back")).toHaveCount(0);
  }
  await fits(page);
  await shot(page, "advanced", testInfo);
  await page.getByTestId("erase-app-data").scrollIntoViewIfNeeded();
  await shot(page, "advanced-end", testInfo);

  await page.getByTestId("other-profiles").click();
  await expect(page.getByTestId("switcher")).toBeVisible();
  await shot(page, "other-profiles", testInfo);
  await page.keyboard.press("Escape");

  await page.getByTestId("settings-keys").click();
  // The export itself, one tap from Advanced (5.1.l).
  await expect(page.getByTestId("page-keys").getByTestId("key-export")).toBeVisible();
  await shot(page, "profile-key", testInfo);
  // Back leads to Advanced, then on a phone to the home, where its row is (#530).
  await back(page, testInfo);
  await expect(page.getByTestId("advanced")).toBeVisible();
  if (isDesktop(testInfo)) {
    await expect(page.getByTestId("page-back")).toHaveCount(0);
    await expect(advancedRow).toHaveAttribute("aria-current", "true");
  } else {
    await back(page, testInfo);
    await expect(page.getByTestId("settings-home")).toBeVisible();
    await expect(page.getByTestId("advanced")).toHaveCount(0);
  }
});

// Each of Advanced's pages opens from it, and back leads to Advanced, then home (#530).
for (const id of ["relays", "keys", "quarantined", "developer"]) {
  test(`Advanced opens ${id}, and back leads to Advanced, then home`, async ({ page }, testInfo) => {
    await openSettings(page, testInfo);
    await openAdvanced(page);
    await page.getByTestId(`settings-${id}`).click();
    await expect(page.getByTestId(`page-${id}`)).toBeVisible();
    await back(page, testInfo);
    await expect(page.getByTestId("advanced")).toBeVisible();
    if (isDesktop(testInfo)) {
      await expect(page.getByTestId("page-back")).toHaveCount(0);
      await expect(page.getByTestId("settings-advanced")).toHaveAttribute("aria-current", "true");
    } else {
      await back(page, testInfo);
      await expect(page.getByTestId("settings-home")).toBeVisible();
    }
  });
}

test("Signer app is on Advanced where a signer app holds the key", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1&signer=paired");
  await toSettings(page, isDesktop(testInfo));
  await openAdvanced(page);
  await expect(page.getByTestId("settings-signer")).toHaveText("Signer appThe app that holds your profile key");
  await expect(page.getByTestId("settings-keys")).toHaveText("Profile key and IDSee your public ID");
  await shot(page, "advanced-signer", testInfo);
  await page.getByTestId("settings-signer").click();
  await expect(page.getByTestId("page-signer").getByTestId("signer-info")).toBeVisible();
  await shot(page, "signer", testInfo);
  // Back leads to Advanced, then on a phone to the home (#530).
  await back(page, testInfo);
  await expect(page.getByTestId("advanced")).toBeVisible();
  if (!isDesktop(testInfo)) {
    await back(page, testInfo);
    await expect(page.getByTestId("settings-home")).toBeVisible();
  }
});

test("the browser's back goes through Advanced to the home on a phone", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a phone's stack");
  await openSettings(page, testInfo);
  await openAdvanced(page);
  await page.getByTestId("settings-relays").click();
  await expect(page.getByTestId("page-relays")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("advanced")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("settings-home")).toBeVisible();
  await expect(page.getByTestId("page-privacy")).toHaveCount(0);
});
