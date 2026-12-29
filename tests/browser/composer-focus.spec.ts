// SPDX-License-Identifier: AGPL-3.0-only
// On a computer a chat opens with the cursor in its text (U16, #417), as on White Noise's Mac; never on a phone, where it
// would raise the keyboard, nor away from a dialog or a search.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/417/${name}-${project.name}.png`, animations: "disabled" });

const text = (page: Page) => page.getByTestId("composer-text");
const openChat = (page: Page, name: RegExp) => page.getByRole("button", { name }).first().click();

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
});

test("a chat opens with the cursor in its text, at any window width", async ({ page }, testInfo) => {
  await openChat(page, /^Book club/);
  await expect(text(page)).toBeFocused();
  // Typing goes into the chat at once, and Return sends.
  await page.keyboard.type("On my way");
  await expect(text(page)).toHaveValue("On my way");
  await shot(page, "opened", testInfo);
  await page.keyboard.press("Enter");
  await expect(text(page)).toHaveValue("");
  await expect(page.getByTestId("bubble").last()).toContainText("On my way");
  await expect(text(page)).toBeFocused();
});

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

/** To the list: beside the chat on a wide window, under it on a narrow one. */
async function toList(page: Page, testInfo: TestInfo) {
  if (!isDesktop(testInfo)) await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("list", { name: "Chats" })).toBeVisible();
}

test("another chat opened from the list takes the cursor too, at the end of its draft", async ({ page }, testInfo) => {
  await openChat(page, /^Book club/);
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("Half a thought");
  await toList(page, testInfo);
  const rows = page.getByRole("list", { name: "Chats" }).getByRole("listitem");
  await rows.filter({ hasNotText: "Book club" }).first().getByRole("button").first().click();
  await expect(page.getByTestId("chat-title")).not.toContainText("Book club");
  await expect(text(page)).toBeFocused();
  await expect(text(page)).toHaveValue("");
  // Back in the first, the cursor is at the end of what was left there.
  await toList(page, testInfo);
  await openChat(page, /^Book club/);
  await expect(text(page)).toBeFocused();
  await expect(text(page)).toHaveValue("Half a thought");
  const caret = await text(page).evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]);
  expect(caret).toEqual(["Half a thought".length, "Half a thought".length]);
});

test("a chat opened beside a search leaves the cursor in it; one that covers the search takes it", async ({ page }, testInfo) => {
  await page.getByTestId("chat-search").fill("book");
  await openChat(page, /^Book club/);
  await expect(text(page)).toBeVisible();
  // A wide window keeps the search open beside the chat; on a narrow one the chat covers the list and its search.
  if (isDesktop(testInfo)) await expect(text(page)).not.toBeFocused();
  else await expect(text(page)).toBeFocused();
  await shot(page, "from-search", testInfo);
});

test("a chat that opens under a dialog leaves the focus in the dialog", async ({ page }) => {
  // As a notification may open a chat while a sheet is up: a modal is there when the chat opens.
  await page.evaluate(() => {
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("role", "dialog");
    modal.dataset.testid = "stand-in-dialog";
    document.body.append(modal);
  });
  await openChat(page, /^Book club/);
  await expect(text(page)).toBeVisible();
  await expect(text(page)).not.toBeFocused();
});

// A composer that comes back when a thread closes leaves the focus on the thread's chip: threads.spec.ts, "a thread is
// opened, read, answered, nested and left".

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a chat opens without the cursor in its text, so the keyboard stays down", async ({ page }, testInfo) => {
    await page.getByRole("button", { name: /^Book club/ }).first().tap();
    await expect(text(page)).toBeVisible();
    await expect(text(page)).not.toBeFocused();
    await shot(page, "phone-opened", testInfo);
  });
});
