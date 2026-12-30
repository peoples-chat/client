// SPDX-License-Identifier: AGPL-3.0-only
// What a person sees of the move to MDK v0.22.0 (#402): the version in Settings, and the setup check's text for a relay
// that refused it for too many requests (White Noise: AccountSetupPresentation.swift `issue(_:)`, `.rateLimited`).
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/402/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Settings names the app's version, and About the MDK the app links (UI spec U9, #411)", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByTestId("shell")).toBeVisible();
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("version")).toHaveText("Version 0.1.0");
  await page.getByTestId("version").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "settings-version", testInfo);
  await page.getByTestId("settings-help").click();
  await page.getByTestId("help-about").click();
  await expect(page.getByTestId("about-mdk")).toContainText("0.24.0");
});

test("a relay that limits the check's rate is said so", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/setup.html?setup=device-rate-limited");
  await page.getByTestId("review").click();
  await expect(page.getByTestId("setup-callout")).toContainText("A server rate-limited this check. Wait a moment and retry.");
  await fits(page);
  await shot(page, "setup-rate-limited", testInfo);
});
