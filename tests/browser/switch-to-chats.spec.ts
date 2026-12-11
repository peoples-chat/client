// SPDX-License-Identifier: AGPL-3.0-only
// Switching profile from the settings opens the chosen profile's chats, with no chat open (#518), at both widths, light
// and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/518/${name}-${project.name}.png`, animations: "disabled" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

for (const count of [2, 4]) {
  test(`choosing another of ${count} profiles opens its chats`, async ({ page }, testInfo) => {
    await page.goto(`/tests/browser/settings/index.html?accounts=${count}`);
    await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
    await openAdvanced(page);
    await page.getByTestId("other-profiles").click();
    const rows = page.getByTestId("switcher").getByTestId(/^profile-/);
    await expect(rows).toHaveCount(count);
    await shot(page, `switcher-${count}`, testInfo);
    await rows.nth(1).click();
    await expect(page.getByTestId("switcher")).toHaveCount(0);
    await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
    await expect(page.getByTestId("list").getByTestId("chats")).toBeVisible();
    await expect(page.getByTestId("composer")).toHaveCount(0);
    await shot(page, `chats-after-switch-${count}`, testInfo);
  });
}

test("closing the switcher stays in the settings", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=3");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await openAdvanced(page);
  await page.getByTestId("other-profiles").click();
  await expect(page.getByTestId("switcher")).toBeVisible();
  // A phone's sheet has no close button; Escape closes it at both widths.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("switcher")).toHaveCount(0);
  await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "settings");
  await expect(page.getByTestId("advanced")).toBeVisible();
  await shot(page, "cancelled", testInfo);
});
