// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About's App updates, the update dialog and the Restart now band (#381), at both widths, light and dark,
// over the fake updater (src/backend/fake/areas/updates.ts; `?update=` and `?updater=` in fromUrl.ts).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { UpdatePhase } from "../../src/backend/backend";
import type { FakeBackend } from "../../src/backend/fake";

declare global {
  interface Window {
    fake: FakeBackend;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/381/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-11T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** Nothing sticks out of the screen or the settings pane. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() => [...document.querySelectorAll(".settings-pane")].every((box) => box.scrollWidth <= box.clientWidth)),
  ).toBe(true);
}

async function openAbout(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/system-settings/index.html${search}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-help").click();
  await page.getByTestId("help-about").click();
  await expect(page.getByTestId("subpage-about")).toBeVisible();
}

const enter = (page: Page, phase: UpdatePhase) => page.evaluate((next) => window.fake.updates.setPhase(next), phase);

test("About: App updates, Check now and the automatic checks", async ({ page }, testInfo) => {
  await openAbout(page, testInfo);
  const row = page.getByTestId("about-updates");
  await expect(row).toContainText("Check for updates");
  await expect(page.getByRole("switch", { name: "Automatically check for updates" })).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("about-update-check").click();
  await expect(row).toContainText("Up to date");
  await fits(page);
  await shot(page, "about-up-to-date", testInfo);

  await page.getByRole("switch", { name: "Automatically check for updates" }).click();
  await expect(page.getByRole("switch", { name: "Automatically check for updates" })).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(async () => (await window.fake.commands.updateStatus()).automaticChecks)).toBe(false);
});

test("an update: the band, the dialog, the download and Restart now", async ({ page }, testInfo) => {
  await openAbout(page, testInfo, "?update=0.2.0");
  await page.getByTestId("about-update-check").click();
  const band = page.getByTestId("update-band");
  await expect(band).toContainText("Update available");
  await expect(band).toContainText("Version 0.2.0 is available.");
  await expect(page.getByTestId("about-updates")).toContainText("Version 0.2.0 is available.");
  await fits(page);
  await shot(page, "about-available", testInfo);

  await band.getByRole("button", { name: "Update" }).click();
  const dialog = page.getByTestId("update-dialog");
  await expect(dialog).toContainText("Download update?");
  await expect(dialog).toContainText("Version 0.2.0 will be downloaded and verified before install.");
  await fits(page);
  await shot(page, "dialog-download", testInfo);

  // The download's progress, held still for the picture.
  await page.evaluate(() => {
    window.fake.updates.downloadStepMs = 60_000;
  });
  await dialog.getByRole("button", { name: "Download" }).click();
  await enter(page, { type: "downloading", version: "0.2.0", downloaded: 21_000_000, total: 48_000_000 });
  await expect(dialog).toContainText("Downloading update");
  await expect(dialog).toContainText("20 MB of 46 MB");
  await shot(page, "dialog-downloading", testInfo);
  await dialog.getByRole("button", { name: "Hide" }).click();
  await expect(dialog).toBeHidden();
  await expect(band).toContainText("Downloading version 0.2.0…");
  await shot(page, "band-downloading", testInfo);

  await enter(page, { type: "ready", version: "0.2.0" });
  await expect(band).toContainText("Ready to install");
  await expect(band.getByRole("button", { name: "Restart now" })).toBeVisible();
  await expect(page.getByTestId("about-updates")).toContainText("Version 0.2.0 is ready to install.");
  await fits(page);
  await shot(page, "band-restart-now", testInfo);

  await page.getByTestId("about-updates").getByRole("button", { name: "Restart now" }).click();
  await expect(band).toBeHidden();
  // The fake starts again in the new version, which the last check knew of.
  await expect(page.getByTestId("about-updates")).toContainText("Up to date");
  expect(await page.evaluate(async () => (await window.fake.commands.updateStatus()).currentVersion)).toBe("0.2.0");
});

test("the dialog: Ready to install and Update failed", async ({ page }, testInfo) => {
  await openAbout(page, testInfo);
  await enter(page, { type: "ready", version: "0.2.0" });
  await page.getByTestId("about-updates").getByRole("button", { name: "Restart now" }).waitFor();
  // The band's Show leads to the dialog while downloading; once ready, the dialog says Ready to install.
  await enter(page, { type: "downloading", version: "0.2.0", downloaded: 0, total: null });
  await page.getByTestId("update-band").getByRole("button", { name: "Show" }).click();
  await expect(page.getByTestId("update-dialog")).toContainText("0 bytes downloaded");
  await enter(page, { type: "ready", version: "0.2.0" });
  await expect(page.getByTestId("update-dialog")).toContainText("Version 0.2.0 downloaded and verified. Restart now to install it.");
  await shot(page, "dialog-ready", testInfo);

  await enter(page, { type: "failed", stage: "download", version: "0.2.0" });
  await expect(page.getByTestId("update-dialog")).toContainText("Update failed");
  await expect(page.getByTestId("update-dialog")).toContainText("The update download failed.");
  await expect(page.getByTestId("update-band").getByRole("button", { name: "Retry" })).toBeAttached();
  await shot(page, "dialog-failed", testInfo);
});

test("no updater: a proxy, a package manager", async ({ page }, testInfo) => {
  await openAbout(page, testInfo, "?updater=proxy");
  await expect(page.getByTestId("about-updates")).toContainText("No checks while a proxy is set.");
  await expect(page.getByTestId("about-update-check")).toHaveCount(0);
  await fits(page);
  await shot(page, "about-proxy", testInfo);

  await openAbout(page, testInfo, "?updater=packageManaged");
  await expect(page.getByTestId("about-updates")).toContainText("Your system’s package manager updates this app.");
  await expect(page.getByTestId("about-update-automatic")).toHaveCount(0);
  await shot(page, "about-package-manager", testInfo);
});

test("a phone has no App updates", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/system-settings/index.html?phone");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-help").click();
  await page.getByTestId("help-about").click();
  await expect(page.getByTestId("about-version")).toBeVisible();
  await expect(page.getByTestId("about-updates")).toHaveCount(0);
});
