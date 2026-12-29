// SPDX-License-Identifier: AGPL-3.0-only
// The other people of a world do something while the page is open, as a test asks: each by a command of their own app,
// so the page shows what a real peer causes. This is what `fake.receiveMessage` is for the fake.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const row = (page: Page, title: string) => page.getByRole("list", { name: "Chats" }).getByRole("listitem").filter({ hasText: title });

test("somebody writes while the chat list is open, and somebody else while their chat is", async ({ page, makeWorld }) => {
  const world = await makeWorld({}, "default");
  await page.goto(`/${world.search}`);
  await expect(row(page, "Ana").getByRole("img", { name: "2 unread messages" })).toBeVisible();

  // Ana's chat with Ava is "Ava" in Ana's list.
  await world.as("Ana").say("Ava", "Are you there?");
  await expect(row(page, "Ana")).toContainText("Are you there?");
  await expect(row(page, "Ana").getByRole("img", { name: "3 unread messages" })).toBeVisible();

  // In an open chat it comes into the timeline.
  await page.getByTestId("chats").locator("button.chat-open", { hasText: "Book club" }).click();
  await expect(page.getByTestId("action-row").filter({ hasText: "The next one is on Friday" })).toBeVisible();
  await world.as("Carla").say("Book club", "Who has the book now?");
  await expect(page.getByTestId("action-row").filter({ hasText: "Who has the book now?" })).toBeVisible();
});

test("a test is told what somebody could not do", async ({ makeWorld }) => {
  const world = await makeWorld({}, "default");
  await expect(world.as("Zoe").say("Ava", "Hello")).rejects.toThrow("nobody of this world is called Zoe");
  await expect(world.as("Ana").command("no_such_command")).rejects.toThrow("no command no_such_command");
});
