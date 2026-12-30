// SPDX-License-Identifier: AGPL-3.0-only
// Direct chats, message types and actions: two people, each in their own app, over a relay on this machine, on the
// conversation screen. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { choose, chatRow, createAccount, directChat, openMenu, row, rows, sees, send, startChat } from "./steps.ts";

test("a direct chat: started by npub, accepted, and messages both ways", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const group = await startChat(alice, bob);
  await alice.shot("messages-1-started");

  const atBob = bob.page.getByTestId(`chat-${group}`);
  await test.step("Bob accepts the invitation", async () => {
    await expect(atBob).toContainText("Wants to chat with you");
    await atBob.click();
    await expect(bob.page.getByTestId("invitation")).toBeVisible();
    await bob.shot("messages-2-invitation");
    await bob.page.getByTestId("accept-invitation").click();
    await expect(bob.page.getByTestId("invitation")).toHaveCount(0);
    await expect(bob.page.getByTestId("composer-text")).toBeVisible();
  });

  await test.step("Alice writes, Bob reads it in the conversation and in the list", async () => {
    await send(alice, "Hello Bob");
    await sees(bob, "Hello Bob");
    await expect(atBob).toContainText("Hello Bob");
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alice");
  });

  await test.step("Bob writes back, Alice reads", async () => {
    await send(bob, "Hi Alice");
    const received = await sees(alice, "Hi Alice");
    await expect(received.getByTestId("message")).toHaveAccessibleName("Message from Bob");
    await expect(row(alice.page, "Hello Bob").getByTestId("message")).toHaveAccessibleName("Your message");
    await alice.shot("messages-3-both-ways");
    await bob.shot("messages-3-both-ways");
  });

  await test.step("a message with formatting and one that is only an emoji arrive as such", async () => {
    await send(alice, "This is **bold** and `code`", "This is bold and code");
    const formatted = await sees(bob, "This is bold and code");
    await expect(formatted.locator(".md-bold")).toHaveText("bold");
    await expect(formatted.locator(".ui-mono")).toHaveText("code");
    const party = alice.page.getByTestId("composer-text");
    await party.fill("🎉");
    await party.press("Enter");
    await expect(rows(bob.page).getByTestId("standalone-emoji")).toContainText("🎉");
  });
});

test("message actions: reply, react, edit, delete and copy, as the other sees them", async ({ alice, bob }) => {
  await directChat(alice, bob);

  await test.step("Bob replies to Alice's message", async () => {
    await choose(bob.page, row(bob.page, "Hello Bob"), "reply");
    await expect(bob.page.getByTestId("composer-reply")).toContainText("Hello Bob");
    await send(bob, "A reply");
    const reply = await sees(alice, "A reply");
    await expect(reply.getByTestId("quote")).toContainText("Hello Bob");
  });

  const reacted = await test.step("Alice reacts to the reply, Bob sees the reaction and who made it", async () => {
    await openMenu(alice.page, row(alice.page, "A reply"));
    const quick = alice.page.getByTestId("action-menu").getByTestId("quick-reaction").first();
    const emoji = (await quick.textContent())?.trim() ?? "";
    expect(emoji).not.toBe("");
    await quick.click();
    await expect(row(alice.page, "A reply").getByTestId("reaction")).toContainText(emoji);
    const atBob = row(bob.page, "A reply").getByTestId("reaction");
    // One reaction is its emoji alone; the accessible name has the count.
    await expect(atBob).toHaveText(emoji);
    await expect(atBob).toHaveAccessibleName(`${emoji}, 1 reaction`);
    await alice.shot("messages-4-reply-reaction");
    await bob.shot("messages-4-reply-reaction");
    return emoji;
  });

  await test.step("Bob adds the same reaction by pressing it, Alice counts two; he takes it back", async () => {
    await row(bob.page, "A reply").getByTestId("reaction").click();
    await expect(row(alice.page, "A reply").getByTestId("reaction")).toContainText("2");
    await row(bob.page, "A reply").getByTestId("reaction").click();
    await expect(row(alice.page, "A reply").getByTestId("reaction")).toHaveText(reacted);
  });

  await test.step("Alice edits her message, Bob sees the new text marked as edited", async () => {
    // The reply quotes it too: the first is the message itself.
    await choose(alice.page, row(alice.page, "Hello Bob").first(), "edit");
    await expect(alice.page.getByTestId("composer-edit")).toBeVisible();
    const field = alice.page.getByTestId("composer-text");
    await expect(field).toHaveValue("Hello Bob");
    await field.fill("Hello again, Bob");
    await field.press("Enter");
    await expect(alice.page.getByTestId("composer-edit")).toBeHidden();
    await expect(row(bob.page, "Hello again, Bob")).toHaveCount(2);
    const edited = row(bob.page, "Hello again, Bob").first();
    await expect(edited.getByTestId("edited")).toBeVisible();
    // The reply quotes what the message says now.
    await expect(row(bob.page, "A reply").getByTestId("quote")).toContainText("Hello again, Bob");
    await bob.shot("messages-5-edited");
  });

  await test.step("Bob copies Alice's message", async () => {
    await choose(bob.page, row(bob.page, "Hello again, Bob").first(), "copy");
    expect(await bob.page.evaluate(() => navigator.clipboard.readText())).toBe("Hello again, Bob");
  });

  await test.step("Alice deletes a message for everyone, Bob sees that it was deleted", async () => {
    await send(alice, "Gone soon");
    await sees(bob, "Gone soon");
    await choose(alice.page, row(alice.page, "Gone soon"), "delete");
    await alice.page.getByTestId("delete-for-everyone").click();
    // In a chat of two both are admins. The message was Alice's own, and MDK takes back one's own message as its
    // author, also for an admin (since v0.22.0; the core's mutations_tests.rs asks the same). An admin's delete of
    // somebody else's message: safety.spec.ts.
    await expect(alice.page.getByTestId("deleted")).toHaveText("You deleted this message.");
    await expect(bob.page.getByTestId("deleted")).toHaveText("This message was deleted.");
    await expect(row(bob.page, "Gone soon")).toHaveCount(0);
    await expect(chatRow(bob.page, "Alice")).not.toContainText("Gone soon");
    await alice.shot("messages-6-deleted");
    await bob.shot("messages-6-deleted");
  });

  await test.step("Bob deletes one of Alice's messages for himself only: Alice still has it", async () => {
    await send(alice, "Only Bob hides this");
    await sees(bob, "Only Bob hides this");
    await choose(bob.page, row(bob.page, "Only Bob hides this"), "delete");
    await bob.page.getByTestId("delete-for-me").click();
    await expect(row(bob.page, "Only Bob hides this")).toHaveCount(0);
    await send(bob, "Still there?");
    await sees(alice, "Still there?");
    await expect(row(alice.page, "Only Bob hides this")).toBeVisible();
  });
});
