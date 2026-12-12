// SPDX-License-Identifier: AGPL-3.0-only
// One vocabulary (UI spec U9 and its section 5.1, #411), at both widths, light and dark: the own profile (board 7.9.2), the
// profile key (board 7.3.5), somebody's profile, the settings' version line, and the sign-in's server step. No White Noise
// source: White Noise says account, private key, relay and npub here; the words are the spec's.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openSettingsRow } from "./advanced";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/411/${name}-${project.name}.png`, animations: "disabled" });

/** The protocol's words and the words section 5.1 replaces, which no ordinary screen shows. */
const notOurs = /\b(accounts?|private key|secret key|identity|npub|nsec|invitations?|conversations?|relays?|nostr|marmot|mdk|meshcore)\b/i;

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openSettings(page: Page, testInfo: TestInfo, path = "/tests/browser/profile/index.html") {
  await page.goto(path);
  await toSettings(page, isDesktop(testInfo));
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the settings name the app's version, without MDK", async ({ page }, testInfo) => {
  await openSettings(page, testInfo, "/");
  await expect(page.getByTestId("version")).toHaveText("Version 0.1.0");
  await page.getByTestId("version").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "settings", testInfo);
});

test("the own profile says profile, and keeps “Verified Nostr address” (7.9.2)", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-profile").click();
  const own = page.getByTestId("page-profile");
  await expect(own).toBeVisible();
  await expect(page.getByLabel("Verified Nostr address", { exact: true })).toBeVisible();
  await expect(page.getByTestId("profile-key")).toContainText("Back up your profile");
  await expect(page.getByTestId("sign-out")).toBeVisible();
  await expect(own).not.toContainText(/\baccount|private key|npub/i);
  await fits(page);
  await shot(page, "own-profile", testInfo);
});

test("the profile key is backed up, and its keys are a public key and the unprotected profile key (7.3.5)", async ({
  page,
}, testInfo) => {
  await openSettings(page, testInfo);
  // Advanced's "Profile key and ID" (U13).
  await openSettingsRow(page, "keys");
  await expect(page.getByRole("region", { name: "Back up your profile" })).toBeVisible();
  await shot(page, "profile-key", testInfo);
  await expect(page.getByTestId("key-more-options")).toHaveText("More optionsPublic key and unprotected profile key");
  await page.getByTestId("key-more-options").click();
  const more = page.getByTestId("key-more");
  await expect(more).toContainText("Unprotected profile key");
  await expect(page.getByTestId("copy-private-key")).toHaveAccessibleName("Copy profile key");
  await expect(more).not.toContainText(/private key|secret key|export/i);
  await page.getByTestId("copy-private-key").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "profile-key-more", testInfo);
});

test("somebody's profile is a Profile, with their code and the groups in common", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/profile/index.html?person=1");
  const sheet = page.getByTestId("profile-sheet");
  await expect(sheet.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy code" })).toBeVisible();
  await expect(page.getByTestId("groups")).toContainText("Groups in common");
  await expect(sheet).not.toContainText(notOurs);
  await fits(page);
  await shot(page, "person", testInfo);
});

test("the sign-in's server step speaks of servers", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/setup.html?setup=relays");
  await page.getByTestId("review").click();
  const callout = page.getByTestId("setup-callout");
  await expect(callout).toContainText("Set up your servers");
  // The addresses below it are typed as they are (wss://relay…); the words are not.
  await expect(callout).not.toContainText(notOurs);
  await fits(page);
  await shot(page, "sign-in-servers", testInfo);
});
