// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from "@playwright/test";
import { expect, test } from "./either";
import { toSettings } from "./shell/toSettings";

const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);

// Long words, plural-rich Cyrillic and a Chinese script, with White Noise's texts for settings, loading and retry.
const languages = [
  ["de", "Einstellungen", "Wird geladen…", "Erneut versuchen"],
  ["ru", "Настройки", "Загрузка…", "Повторить"],
  ["zh-Hant", "設定", "正在載入…", "重試"],
] as const;

for (const [language, settings, loading, retry] of languages) {
  test.describe(`the app in ${language}`, () => {
    const shot = (page: Page, name: string, project: string) =>
      page.screenshot({ path: `evidence/249/${name}-${language}-${project}.png` });
    const openSettings = async (page: Page, search: string, desktop: boolean) => {
      await page.goto(`/${search}`);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await toSettings(page, desktop);
      await expect(page.getByRole("heading", { name: settings }).first()).toBeVisible();
    };

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem("appearance.language", value), language);
    });

    test("chats and settings", async ({ page }, { project }) => {
      await page.goto("/");
      await expect(page.getByTestId("shell")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await fits(page);
      await shot(page, "chats", project.name);
      await openSettings(page, "", project.name.startsWith("desktop"));
      await fits(page);
      await shot(page, "settings", project.name);
    });

    test("loading and failed", async ({ page }, { project }) => {
      const desktop = project.name.startsWith("desktop");
      await openSettings(page, "?hold=appInfo", desktop);
      await expect(page.getByTestId("version-loading")).toHaveText(loading);
      // By its id: the real core's answers take a moment, in which the page beside it says "Loading…" too.
      await expect(page.getByTestId("version-loading")).toHaveRole("status");
      await fits(page);
      await shot(page, "loading", project.name);

      await openSettings(page, "?refuse=appInfo", desktop);
      // White Noise has no text for this one; it is in untranslated.ts and shows in English.
      await expect(page.getByRole("alert")).toHaveText("Something went wrong. Please try again.");
      const again = page.getByRole("button", { name: retry });
      await expect(again).toHaveAttribute("data-testid", "version-retry");
      await again.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alert")).toBeVisible();
      await fits(page);
      await shot(page, "failed", project.name);
    });
  });
}
