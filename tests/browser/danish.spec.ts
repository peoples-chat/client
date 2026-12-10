// SPDX-License-Identifier: AGPL-3.0-only
// #1039: the app in Danish, chosen in Settings > Appearance > Language, or the system's language.
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { da } from "../../src/i18n/locales/da";

const desktop = (testInfo: TestInfo) => testInfo.project.name.startsWith("desktop");
const shot = (page: Page, name: string, testInfo: TestInfo) =>
  page.screenshot({ path: `evidence/1039/${name}-${testInfo.project.name}.png`, animations: "disabled" });
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-12-04T09:30:00Z"));
});

test.describe("chosen in the language picker", () => {
  test.use({ locale: "en-US" });

  test("Dansk is offered, and choosing it turns the app Danish", async ({ page }, testInfo) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.getByTestId(desktop(testInfo) ? "rail-profile" : "open-settings").click();
    await page.getByTestId("settings-appearance").click();
    await page.getByTestId("language").click();
    await expect(page.getByTestId("languages").getByRole("radio", { name: "Dansk" })).toBeVisible();
    await page.getByTestId("languages").getByRole("radio", { name: "Dansk" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "da");
    await expect(page.getByTestId("languages").getByRole("radio", { name: "Dansk" })).toBeChecked();
    await expect(page.getByTestId("languages")).toContainText(da["accountSettings.app-language"] as string);
    await shot(page, "language-picker", testInfo);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("language")).toContainText("Dansk");
    await expect(page.getByText(da["accountSettings.theme"] as string).first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("appearance.language"))).toBe("da");
    await fits(page);
    await shot(page, "appearance", testInfo);

    // Remembered when the app starts again.
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "da");
  });
});

test.describe("with a Danish system language", () => {
  test.use({ locale: "da-DK", timezoneId: "Europe/Copenhagen" });

  test("the app starts in Danish: chat list, chat, new chat and settings", async ({ page }, testInfo) => {
    await page.goto("/");
    await expect(page.getByTestId("chats")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "da");
    expect(await page.evaluate(() => navigator.languages)).toEqual(["da-DK"]);
    await expect(page.getByTestId("new-chat")).toHaveAccessibleName(/./);
    await fits(page);
    await shot(page, "chat-list", testInfo);

    // A row of the list: its button is `chat-<id>`.
    await page.getByTestId("chats").locator('button[data-testid^="chat-"]').first().click();
    await expect(page.getByTestId("chat-title")).toBeVisible();
    await fits(page);
    await shot(page, "chat", testInfo);

    await page.goto("/");
    await page.getByTestId("new-chat").click();
    await expect(page.getByTestId("new-chat-sheet")).toBeVisible();
    await expect(page.getByTestId("new-chat-new-group")).toContainText(da["people.new-group"] as string);
    await fits(page);
    await shot(page, "new-chat", testInfo);

    await page.goto("/");
    await page.getByTestId(desktop(testInfo) ? "rail-profile" : "open-settings").click();
    await expect(page.getByRole("heading", { name: da["settings.title"] as string }).first()).toBeVisible();
    await fits(page);
    await shot(page, "settings", testInfo);
  });

  test("the onboarding is Danish", async ({ page }, testInfo) => {
    await page.goto("/?new");
    await expect(page.getByTestId("create-account")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "da");
    // A computer's Welcome is the code to link it (#413).
    await expect(page.getByTestId("create-account")).toHaveText(da["onboarding.new-here"] as string);
    await expect(page.getByTestId("sign-in")).toHaveText(da["onboarding.use-key"] as string);
    await fits(page);
    await shot(page, "onboarding", testInfo);

    await page.getByTestId("create-account").click();
    await expect(page.getByTestId("name")).toBeVisible();
    await fits(page);
    await shot(page, "onboarding-name", testInfo);
  });
});
