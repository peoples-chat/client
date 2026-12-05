// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a contact (#1007, board 1.5.4 and 5.3.29), as main.tsx starts the app on the fake: Contact in +, the people picker,
// the card each person becomes, and the "Share contact" row of a chat's details. Both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1007/${name}-${project.name}.png`, animations: "disabled" });

/** Nothing sticks out of the window. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openAna(page: Page) {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Ana/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");
}

/** Contact in +: the desktop's menu, or the phone's drawer (behind More when the row is full). */
async function chooseContact(page: Page, testInfo: TestInfo) {
  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    const menu = page.getByRole("menu", { name: "Add attachment" });
    await expect(menu.getByRole("menuitem", { name: "Contact" })).toBeVisible();
    await shot(page, "attach", testInfo);
    await menu.getByRole("menuitem", { name: "Contact" }).click();
    return;
  }
  const more = page.getByTestId("attach-option-more");
  if (await more.isVisible()) await more.click();
  await expect(page.getByTestId("attach-option-contact")).toBeVisible();
  await shot(page, "attach", testInfo);
  await page.getByTestId("attach-option-contact").click();
}

test("Contact in + sends the people chosen, and each is a card with photo, name and Message", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openAna(page);
  await chooseContact(page, testInfo);

  const picker = page.getByTestId("contact-picker");
  await expect(page.getByRole("dialog", { name: "Share a contact" })).toBeVisible();
  await expect(picker.getByTestId("contact-picker-send")).toBeDisabled();
  await picker.getByRole("checkbox", { name: "Cleo Hart" }).click();
  await picker.getByRole("checkbox", { name: "Dani Roe" }).click();
  await expect(picker).toContainText("2 selected");
  await expect(picker.getByRole("checkbox", { name: "Cleo Hart" })).toBeChecked();
  await fits(page);
  await shot(page, "picker", testInfo);

  await picker.getByTestId("contact-picker-send").click();
  await expect(picker).toHaveCount(0);
  const cards = page.getByTestId("contact-card");
  await expect(cards.getByTestId("contact-card-name")).toHaveText(["Cleo Hart", "Dani Roe"]);
  await expect(cards.getByTestId("contact-card-message")).toHaveText(["Message", "Message"]);
  await expect(cards.first().getByTestId("avatar-picture")).toBeVisible();
  // What went out (nostr: and the npub alone) is asserted in src/features/conversation/contact/contact.test.tsx.
  // The card fits in the bubble and the bubble on the screen.
  const [card, bubble] = await Promise.all([cards.last().boundingBox(), page.getByTestId("bubble").last().boundingBox()]);
  expect(card && bubble && card.x >= bubble.x && card.x + card.width <= bubble.x + bubble.width + 0.5).toBe(true);
  await fits(page);
  await shot(page, "cards", testInfo);

  // The card opens the person; Message goes to a chat with them.
  await cards.first().getByTestId("contact-card-open").click();
  await expect(page.getByTestId("profile-sheet").getByTestId("profile-name")).toHaveText("Cleo Hart");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  await cards.first().getByTestId("contact-card-message").click();
  await expect(page.getByTestId("conversation-chooser")).toBeVisible();
  await shot(page, "message-chooser", testInfo);
  await page.getByTestId("conversation-chooser").locator("[data-testid^=choice-]").first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Ben");
  expect(errors).toEqual([]);
});

test("a chat's details have Share contact, which shows the person's code and link", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openAna(page);
  await page.getByTestId("open-details").click();
  const row = page.getByTestId("share-contact");
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText("Share contact");
  await expect(row).toContainText("Copy Bo Marsh's address or show the code");
  expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await shot(page, "details-share-row", testInfo);

  await row.click();
  const sheet = page.getByTestId("share-contact-sheet");
  await expect(page.getByRole("dialog", { name: "Share contact" })).toBeVisible();
  await expect(sheet.getByTestId("qr-code")).toBeVisible();
  await expect(sheet.getByTestId("copy-own-link")).toBeVisible();
  await expect(sheet.getByTestId("share-picture")).toHaveCount(0);
  await fits(page);
  await shot(page, "share-contact", testInfo);
  expect(errors).toEqual([]);
});
