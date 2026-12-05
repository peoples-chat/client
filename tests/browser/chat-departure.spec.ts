// SPDX-License-Identifier: AGPL-3.0-only
// Delete chat and Leave group from the chat list (#979): the menu, the swipes and the questions, at both widths and in
// both schemes, with the fake's own chats (1 "Weekend trip", the account its only admin; 2 Ana, a chat of two; 3 "Book
// club"; 8 "Running group", left).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/979/${name}-${project.name}.png`, animations: "disabled" });
const id = (number: number) => number.toString(16).padStart(32, "0");
const chat = (page: Page, number: number) => page.getByTestId(`chat-${id(number)}`);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

/** The row's menu: at the pointer on a desktop, a sheet on a phone. */
async function menuOf(page: Page, number: number, testInfo: TestInfo) {
  await chat(page, number).click({ button: "right" });
  return isDesktop(testInfo)
    ? page.getByTestId("chat-menu").getByRole("menuitem")
    : page.getByTestId("chat-actions").getByTestId(/^action-/);
}

/** A finger swipes the row towards the start, to its trailing actions. */
const swipeAside = (page: Page, number: number) =>
  chat(page, number).evaluate((row) => {
    const box = row.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const send = (type: string, at: number) =>
      row.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: at, clientY: y }),
      );
    send("pointerdown", x);
    for (let step = 1; step <= 8; step += 1) send("pointermove", x - (150 * step) / 8);
    send("pointerup", x - 150);
  });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
  await page.goto("/tests/browser/chats/index.html?chats=usual");
  await expect(chat(page, 2)).toBeVisible();
});

test("a chat of two ends its menu with Delete chat, asks in one sentence, and is removed", async ({ page }, testInfo) => {
  const items = await menuOf(page, 2, testInfo);
  await expect(items.last()).toHaveText("Delete chat");
  await expect(items.filter({ hasText: "Leave" })).toHaveCount(0);
  await fits(page);
  await shot(page, "menu-chat-of-two", testInfo);
  await page.getByTestId("action-delete").click();
  const confirm = page.getByTestId("delete-confirm");
  await expect(confirm.getByRole("heading")).toHaveText("Delete this chat?");
  await expect(confirm).toContainText("It is removed from this device.");
  await fits(page);
  await shot(page, "delete-confirm", testInfo);
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(chat(page, 2)).toHaveCount(0);
});

test("a group ends its menu with Leave group, asks, and is left", async ({ page }, testInfo) => {
  const items = await menuOf(page, 3, testInfo);
  await expect(items.last()).toHaveText("Leave group");
  await expect(items.filter({ hasText: "Delete" })).toHaveCount(0);
  await fits(page);
  await shot(page, "menu-group", testInfo);
  await page.getByTestId("action-leave").click();
  const confirm = page.getByTestId("leave-confirm");
  await expect(confirm.getByRole("heading")).toHaveText("Leave “Book club”?");
  await expect(confirm).toContainText("You'll stop getting messages from this group.");
  await fits(page);
  await shot(page, "leave-confirm", testInfo);
  await confirm.getByRole("button", { name: "Leave group" }).click();
  // A group you left stays in the list and says so (#978).
  await expect(chat(page, 3)).toContainText("You left");
});

test("the only admin chooses who takes over before leaving", async ({ page }, testInfo) => {
  await menuOf(page, 1, testInfo);
  await page.getByTestId("action-leave").click();
  const sheet = page.getByTestId("admin-handoff");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("radio").first().check();
  await fits(page);
  await shot(page, "handoff", testInfo);
  await page.getByTestId("admin-handoff-confirm").click();
  await expect(chat(page, 1)).toContainText("You left");
});

test("a group that was left ends its menu with Delete chat", async ({ page }, testInfo) => {
  // In the list itself (#978), not under a Left filter.
  await expect(chat(page, 8)).toContainText("You left");
  const items = await menuOf(page, 8, testInfo);
  await expect(items.last()).toHaveText("Delete chat");
  await fits(page);
  await shot(page, "menu-left-group", testInfo);
});

test("the swipes offer Delete for a chat of two and Leave for a group", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "A desktop has the context menu.");
  await swipeAside(page, 2);
  await expect(page.getByTestId("swipe-delete")).toHaveAccessibleName("Delete");
  await expect(page.getByTestId("swipe-leave")).toHaveCount(0);
  await shot(page, "swipe-chat-of-two", testInfo);
  await page.getByTestId("swipe-delete").click();
  await expect(page.getByTestId("delete-confirm")).toBeVisible();
  await page.getByTestId("delete-confirm").getByRole("button", { name: "Cancel" }).click();
  await swipeAside(page, 3);
  await expect(page.getByTestId("swipe-leave")).toHaveAccessibleName("Leave");
  await expect(page.getByTestId("swipe-delete")).toHaveCount(0);
  await shot(page, "swipe-group", testInfo);
  await page.getByTestId("swipe-leave").click();
  await expect(page.getByTestId("leave-confirm")).toBeVisible();
});
