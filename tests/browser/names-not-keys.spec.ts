// SPDX-License-Identifier: AGPL-3.0-only
// Names, not keys, in the last places (#1059, boards 1.6.7, 1.6.1 and 1.5.4): the admin hand-over sheet without key
// lines and with "Leave group" (5.3.23), somebody's profile without a Verified mark (5.1.v), and a shared contact that
// failed as a failed bubble to try again. Both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1059/${name}-${project.name}.png`, animations: "disabled" });
const id = (number: number) => number.toString(16).padStart(32, "0");

/** Nothing sticks out of the window. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("the only admin picks a successor by name and leaves with Leave group", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/chats/index.html?chats=usual");
  const trip = page.getByTestId(`chat-${id(1)}`);
  await trip.click({ button: "right" });
  await (isDesktop(testInfo) ? page.getByTestId("chat-menu") : page.getByTestId("chat-actions"))
    .getByTestId("action-leave")
    .click();
  const sheet = page.getByTestId("admin-handoff");
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toContainText("npub1");
  await expect(page.getByTestId("admin-handoff-confirm")).toHaveText("Leave group");
  await sheet.getByRole("radio").first().check();
  await fits(page);
  await shot(page, "handoff", testInfo);
  await page.getByTestId("admin-handoff-confirm").click();
  await expect(trip).toContainText("You left");
});

test("somebody's profile has their checked address and no Verified mark", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/profile/index.html?person=1");
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await expect(page.getByTestId("profile-address")).toBeVisible();
  await expect(page.getByTestId("profile-sheet").getByText("Verified", { exact: true })).toHaveCount(0);
  await fits(page);
  await shot(page, "profile", testInfo);
});

test("a shared contact that was not sent stays as a failed card and goes on Try Again", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Ana/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");
  await page.evaluate(() => window.fake.failNextSend());

  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    await page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem", { name: "Contact" }).click();
  } else {
    const more = page.getByTestId("attach-option-more");
    if (await more.isVisible()) await more.click();
    await page.getByTestId("attach-option-contact").click();
  }
  const picker = page.getByTestId("contact-picker");
  await picker.getByRole("checkbox", { name: "Cleo Hart" }).click();
  await picker.getByTestId("contact-picker-send").click();

  const failed = page.locator('[data-testid=message][data-state=failed]');
  await expect(failed.getByTestId("contact-card-name")).toHaveText("Cleo Hart");
  await expect(failed.getByTestId("failed-notice")).toHaveText("Not delivered. Tap for options.");
  await fits(page);
  await shot(page, "contact-failed", testInfo);

  await failed.getByTestId("failed-notice").click();
  await expect(page.getByTestId("failed-retry")).toBeVisible();
  await shot(page, "contact-failed-actions", testInfo);
  await page.getByTestId("failed-retry").click();
  await expect(page.locator('[data-testid=message][data-state=failed]')).toHaveCount(0);
  await expect(page.getByTestId("contact-card-name").last()).toHaveText("Cleo Hart");
});
