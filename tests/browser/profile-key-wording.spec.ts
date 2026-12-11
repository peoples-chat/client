// SPDX-License-Identifier: AGPL-3.0-only
// #1051: "profile", not "account", in the key's texts (boards 1.1.2, 1.1.3, 1.8.4, 1.9.1 and 5.1.2). The screens that
// changed, with their screenshots: the sign-in field, the create-profile key card, the key export, the new sign-in card.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openSettingsRow } from "./advanced";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1051/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the sign-in field is the profile key, with the hint of 5.1.2", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/setup.html");
  await page.getByTestId("sign-in").click();
  const field = page.getByTestId("key");
  await expect(field).toBeFocused();
  await expect(page.getByLabel("Profile key", { exact: true })).toHaveAttribute("placeholder", "Your profile key");
  const form = page.getByTestId("sign-in-screen");
  await expect(form).toContainText(
    "The long code you saved. On your other phone you find it in Settings, your profile, Back up your profile.",
  );
  await expect(form).not.toContainText(/Private Key|It starts with nsec/);
  await fits(page);
  await shot(page, "sign-in", testInfo);
  // The error keeps White Noise's words.
  await field.fill("nsec1wrong");
  await expect(page.getByRole("alert")).toHaveText("That profile key isn't valid. Check it and try again.");
});

test("the new profile's key card says profile key", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/index.html");
  await page.getByTestId("create-account").click();
  const form = page.getByTestId("create-profile");
  await expect(form).toContainText("Your profile key is created on this device. Nobody else holds a copy.");
  await expect(form).not.toContainText("account");
  await fits(page);
  await shot(page, "create-profile", testInfo);
});

test("the export is Back up your profile, and saves a profile key file", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  // Advanced's "Profile key and ID" (U13) opens the export itself (#1052).
  await openSettingsRow(page, "keys");
  const sheet = page.getByRole("region", { name: "Back up your profile" });
  await expect(sheet).toBeVisible();
  await shot(page, "profile-key-page", testInfo);
  await expect(page.getByTestId("key-export")).not.toContainText(/account key/i);
  await page.getByTestId("password").fill("correct horse battery");
  await shot(page, "export", testInfo);
  await page.getByTestId("save-key-file").click();
  await expect(page.getByText("Saved as “peoples.chat profile key.txt”.")).toBeVisible();
});

test("a new sign-in was made with your profile key", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/devices/index.html?signins&devices");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-devices").click();
  const card = page.getByTestId("new-sign-in");
  await expect(card).toContainText("A device signed in with your profile key. Was this you?");
  await fits(page);
  await shot(page, "new-sign-in", testInfo);
});
