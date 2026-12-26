// SPDX-License-Identifier: AGPL-3.0-only
// What lies where on a computer in the linocut look: the invite as a letter, the menu of the + button, and the emoji card.
import { expect, type Page, test } from "@playwright/test";

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on the screen`);
  return found;
};

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("desktop"), "a phone has sheets and pages");
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the invite is a letter: in the middle, large, its button as wide as the dialog under it", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("rail-profile").click();
  await page.getByText("Invite people").click();
  const letter = page.getByTestId("invite-dialog").locator(".qr-letter");
  await expect(letter).toContainText("wants to be on your wavelength");
  const [sheet, paper, button, done] = [
    await box(page, "[data-testid=invite-dialog]"),
    await box(page, ".qr-letter"),
    await box(page, "[data-testid=invite-copy]"),
    await box(page, "[data-testid=invite-done]"),
  ];
  expect(Math.abs(paper.x + paper.width / 2 - (sheet.x + sheet.width / 2))).toBeLessThan(2);
  expect(paper.width).toBeGreaterThan(sheet.width * 0.55);
  expect(button.y).toBeGreaterThanOrEqual(paper.y + paper.height);
  expect(button.width).toBeGreaterThan(sheet.width * 0.8);
  // All of it is seen without scrolling.
  expect(done.y + done.height).toBeLessThanOrEqual(sheet.y + sheet.height);
});

test("the menu of the + button starts at the button, not over the chats", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Weekend trip").first().click();
  await page.getByTestId("attach-button").click();
  const button = await box(page, "[data-testid=attach-button]");
  expect(Math.abs((await box(page, ".ui-menu")).x - button.x)).toBeLessThan(2);
});

test("the emoji are a card over the messages, put away by a press beside it or Escape", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Weekend trip").first().click();
  const composer = await box(page, "[data-testid=composer-text]");
  const tray = page.getByTestId("composer-tray");
  await page.getByTestId("emoji-button").click();
  await expect(tray).toBeVisible();
  // The composer stays where it is.
  expect((await box(page, "[data-testid=composer-text]")).y).toBe(composer.y);
  expect((await box(page, "[data-testid=composer-tray]")).width).toBeLessThan(400);
  await page.getByTestId("chat-title").click();
  await expect(tray).toHaveCount(0);
  await page.getByTestId("emoji-button").click();
  await expect(tray).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tray).toHaveCount(0);
  await expect(page.getByTestId("composer-text")).toBeFocused();
});
