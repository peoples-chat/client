// SPDX-License-Identifier: AGPL-3.0-only
// The chat list's states: unread, pinned, muted and archived, as the other's messages drive them. Bob's app is as wide as
// a phone, where the list and the conversation are separate screens. See docs/e2e.md.
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import type { Person } from "./fixtures.ts";
import { chatRow, directChat, rows, sees, send } from "./steps.ts";

const phone = { width: 390, height: 844 };

/** An action of a chat's sheet on a phone (`pin`, `mute`, `unread`, `archive`, …): a finger held on its row brings the sheet. */
async function chatAction(person: Person, group: string, action: string) {
  await person.page.getByTestId(`chat-${group}`).evaluate((row) => {
    const box = row.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, ...at }));
  });
  const sheet = person.page.getByTestId("chat-actions");
  await sheet.getByTestId(`action-${action}`).click();
  await expect(sheet).toHaveCount(0);
}

const unread = (row: Locator) => row.getByRole("img", { name: /unread/i });

test("the chat list: unread, marked unread, pinned, muted and archived", async ({ alice, bob }) => {
  const group = await directChat(alice, bob);
  await bob.page.setViewportSize(phone);
  await bob.page.getByTestId("back").click();
  const atBob = bob.page.getByTestId(`chat-${group}`);
  await expect(atBob).toBeVisible();
  await expect(unread(atBob)).toHaveCount(0);

  await test.step("two messages from Alice: Bob's list counts them and shows the last", async () => {
    // One right after the other, most often in one second: their order is kept all the same (docs/e2e.md › "Bugs found").
    await send(alice, "Are you there?");
    await send(alice, "I have news");
    await expect(atBob).toContainText("I have news");
    await expect(unread(atBob)).toHaveAccessibleName("2 unread messages");
    await bob.shot("chats-1-unread");
    // Only the unread ones.
    await bob.page.getByTestId("folder-chip-system:unread").click();
    await expect(atBob).toBeVisible();
    await bob.page.getByTestId("folder-chip-system:chats").click();
  });

  await test.step("opening the chat reads them; Alice's own list never counted any", async () => {
    await atBob.click();
    await sees(bob, "I have news");
    // Both timelines have them in the order Alice sent them.
    for (const person of [alice, bob]) {
      const texts = await rows(person.page).allInnerTexts();
      const at = (text: string) => texts.findIndex((shown) => shown.includes(text));
      expect(at("Are you there?"), `${person.name}'s order`).toBeGreaterThanOrEqual(0);
      expect(at("Are you there?"), `${person.name}'s order`).toBeLessThan(at("I have news"));
    }
    await bob.page.getByTestId("back").click();
    await expect(unread(atBob)).toHaveCount(0);
    await expect(unread(chatRow(alice.page, "Bob"))).toHaveCount(0);
  });

  await test.step("marked as unread by hand, and read again", async () => {
    await chatAction(bob, group, "unread");
    await expect(unread(atBob)).toBeVisible();
    await bob.shot("chats-2-marked-unread");
    await chatAction(bob, group, "read");
    await expect(unread(atBob)).toHaveCount(0);
  });

  await test.step("pinned and muted: the row says so, and Alice's messages still arrive", async () => {
    await chatAction(bob, group, "pin");
    await expect(atBob.getByRole("img", { name: "Pinned" })).toBeVisible();
    await chatAction(bob, group, "mute");
    await bob.page.getByTestId("mute-picker").getByTestId("mute-oneHour").click();
    await expect(atBob.getByRole("img", { name: "Muted" })).toBeVisible();
    await send(alice, "Can you hear me?");
    await expect(atBob).toContainText("Can you hear me?");
    await expect(unread(atBob)).toBeVisible();
    await bob.shot("chats-3-pinned-muted");
    // Nothing of it is Alice's: her row of the same chat has neither mark.
    const atAlice = chatRow(alice.page, "Bob");
    await expect(atAlice.getByRole("img", { name: "Pinned" })).toHaveCount(0);
    await expect(atAlice.getByRole("img", { name: "Muted" })).toHaveCount(0);
    await chatAction(bob, group, "unmute");
    await expect(atBob.getByRole("img", { name: "Muted" })).toHaveCount(0);
    await chatAction(bob, group, "unpin");
    await expect(atBob.getByRole("img", { name: "Pinned" })).toHaveCount(0);
  });

  await test.step("archived: out of the list, and a new message from Alice finds it among the archived", async () => {
    await chatAction(bob, group, "archive");
    await expect(atBob).toHaveCount(0);
    await send(alice, "Did you archive me?");
    // The Archived row heads the list and opens the archived chats (#978).
    await bob.page.getByTestId("archived-row").click();
    await expect(bob.page.getByTestId("archived-page")).toBeVisible();
    await expect(atBob).toContainText("Did you archive me?");
    await bob.shot("chats-4-archived");
    await chatAction(bob, group, "unarchive");
    await expect(bob.page.getByTestId("archived-page").getByTestId("empty-state")).toBeVisible();
    await bob.page.getByTestId("archived-back").click();
    await expect(bob.page.getByTestId("archived-row")).toHaveCount(0);
    await expect(atBob).toContainText("Did you archive me?");
  });
});
