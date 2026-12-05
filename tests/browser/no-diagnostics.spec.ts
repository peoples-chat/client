// SPDX-License-Identifier: AGPL-3.0-only
// #1021, at both widths, light and dark: "Diagnostics & improvements" and its question at the start are not offered, as
// there is nowhere to send usage data. Whatever the device answered before, no path leads to the switch.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1021/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);
const app = (search = "") => `/tests/browser/system-settings/index.html?${search}`;

/** Nothing on the screen offers the switch, its question or its page. */
async function nothingOffered(page: Page) {
  await expect(page.getByTestId("diagnostics-prompt")).toHaveCount(0);
  await expect(page.getByTestId("settings-diagnostics")).toHaveCount(0);
  await expect(page.getByTestId("share-usage")).toHaveCount(0);
  await expect(page.getByText(/Diagnostics & improvements|Help improve|Share usage/i)).toHaveCount(0);
}

for (const [answer, search] of [
  ["never answered", "diagnostics=ask"],
  ["answered yes", "consent=granted"],
] as const) {
  test(`a device that ${answer} is neither asked nor offered the switch`, async ({ page }, testInfo) => {
    await page.goto(app(search));
    // Over the chats, where the question was asked.
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.waitForTimeout(300);
    await nothingOffered(page);

    await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
    await expect(page.getByTestId("settings-more")).toBeVisible();
    await nothingOffered(page);
    // More settings lists the pages that are left (#1001), Developer tools last.
    await page.getByTestId("settings-more").click();
    await expect(page.getByTestId("settings-developer")).toBeVisible();
    await nothingOffered(page);
    const rows = await page
      .getByTestId("more-settings")
      .locator('[data-testid^="settings-"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid")));
    expect(rows).toEqual([
      "settings-notifications",
      "settings-storage",
      "settings-relays",
      "settings-quarantined",
      "settings-developer",
    ]);

    // Developer tools say what the exporters do, and offer no switch.
    await page.getByTestId("settings-developer").click();
    await page.getByTestId("developer-mode").click();
    await expect(page.getByTestId("exporter-summary")).toBeVisible();
    await nothingOffered(page);

    expect(await calls(page, "usageDiagnosticsSettings")).toEqual([]);
    // Only the harness's own answer, for "answered yes"; the app gives none.
    expect(await calls(page, "setUsageDiagnosticsConsent")).toEqual(search === "consent=granted" ? [[true]] : []);
  });
}

test("the settings that changed", async ({ page }, testInfo) => {
  await page.goto(app("diagnostics=ask"));
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "chats-no-question", testInfo);

  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-more").click();
  await expect(page.getByTestId("settings-developer")).toBeVisible();
  await page.getByTestId("settings-developer").scrollIntoViewIfNeeded();
  await shot(page, "settings-home", testInfo);

  await page.getByTestId("settings-developer").click();
  await page.getByTestId("developer-mode").click();
  await expect(page.getByTestId("exporter-summary")).toHaveText(
    "Usage: Unavailable in this build. Diagnostics: Unavailable in this build.",
  );
  await shot(page, "developer-tools", testInfo);
});
