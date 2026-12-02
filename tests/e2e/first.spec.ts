// SPDX-License-Identifier: AGPL-3.0-only
// The first scenarios of task #922: two people, each in their own app, over a relay on this machine. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import {
  acceptInvitation,
  chatRow,
  clientToken,
  command,
  createAccount,
  groupIdOf,
  ownNpub,
  scopeOf,
  waitForMessage,
  waitUntilReachable,
} from "./steps.ts";

test("a direct chat: invitation, messages both ways, a reply, a reaction, an edit and a delete", async ({ alice, bob }) => {
  await test.step("both create an account", async () => {
    await Promise.all([createAccount(alice), createAccount(bob)]);
    await alice.shot("1-account");
    await bob.shot("1-account");
  });

  const bobNpub = await ownNpub(bob);
  await waitUntilReachable(bob);

  await test.step("Alice finds Bob by his npub and starts a chat", async () => {
    const { page } = alice;
    await page.getByTestId("new-chat").click();
    const sheet = page.getByTestId("new-chat-sheet");
    await sheet.getByTestId("people-search").fill(bobNpub);
    const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: "Bob" });
    await expect(found).toBeVisible();
    await alice.shot("2-found");
    await found.click();
    await expect(sheet).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("chat-title")).toHaveText("Bob");
    await expect(chatRow(page, "Bob")).toBeVisible();
    await alice.shot("3-started");
  });
  const group = await groupIdOf(alice, "Bob");
  const rowAtBob = bob.page.getByTestId(`chat-${group}`);

  await test.step("Bob accepts the invitation", async () => {
    // The same group, as an invitation.
    await expect(rowAtBob).toContainText("has invited you", { timeout: 60_000 });
    await bob.shot("4-invitation-row");
    await rowAtBob.click();
    await expect(bob.page.getByTestId("invitation")).toBeVisible();
    await bob.shot("4-invitation");
    await bob.page.getByTestId("accept-invitation").click();
    await expect(bob.page.getByTestId("invitation")).toHaveCount(0, { timeout: 60_000 });
    // "Unknown user" until Bob's app has Alice's profile, which comes with her first message (below).
    await expect(bob.page.getByTestId("chat-title")).toBeVisible();
  });

  const [aliceScope, bobScope] = await Promise.all([scopeOf(alice), scopeOf(bob)]);

  // The app has no conversation screen yet (#925; ChatPane: "The conversation goes here"): these steps use the commands
  // the composer and the message actions call, through the same bridge, and the chat list shows what arrived. #923 moves
  // them to the screens.
  const hello = await test.step("Alice writes, Bob reads", async () => {
    await command(alice, "send_text_with_client_token", {
      scopeId: aliceScope, groupIdHex: group, text: "Hello Bob", tags: [], clientToken: clientToken(),
    });
    const hello = await waitForMessage(bob, group, (m) => m.plaintext === "Hello Bob", "Alice's message");
    expect(hello.direction).toBe("received");
    await expect(rowAtBob).toContainText("Hello Bob");
    await expect(rowAtBob).toContainText("Alice");
    return hello;
  });

  await test.step("Bob writes back, Alice reads", async () => {
    await command(bob, "send_text_with_client_token", {
      scopeId: bobScope, groupIdHex: group, text: "Hi Alice", tags: [], clientToken: clientToken(),
    });
    await waitForMessage(alice, group, (m) => m.plaintext === "Hi Alice" && m.direction === "received", "Bob's message");
    // Not the chat list's preview: with both messages in one second, it may keep Alice's own (docs/e2e.md).
    await alice.shot("5-messages");
    await bob.shot("5-messages");
  });

  const aliceHello = await waitForMessage(alice, group, (m) => m.plaintext === "Hello Bob", "her own message");

  const reply = await test.step("Bob replies to Alice's message", async () => {
    await command(bob, "reply_to_message_with_client_token", {
      scopeId: bobScope, groupIdHex: group, targetMessageIdHex: hello.messageIdHex, text: "A reply", tags: [],
      clientToken: clientToken(),
    });
    const reply = await waitForMessage(alice, group, (m) => m.plaintext === "A reply", "Bob's reply");
    expect(reply.replyToMessageIdHex).toBe(aliceHello.messageIdHex);
    return reply;
  });

  await test.step("Alice reacts to the reply", async () => {
    await command(alice, "react_to_message", {
      scopeId: aliceScope, groupIdHex: group, targetMessageIdHex: reply.messageIdHex, emoji: "❤️",
    });
    const bobReply = await waitForMessage(bob, group, (m) => m.plaintext === "A reply", "his reply");
    await expect
      .poll(async () => {
        const reactions = await command<{ emoji: string }[]>(bob, "message_reactions", {
          scopeId: bobScope, groupIdHex: group, messageIdHex: bobReply.messageIdHex,
        });
        return reactions.map((reaction) => reaction.emoji);
      }, { timeout: 60_000 })
      .toContain("❤️");
  });

  await test.step("Alice edits her message", async () => {
    await command(alice, "edit_message", {
      scopeId: aliceScope, groupIdHex: group, targetMessageIdHex: aliceHello.messageIdHex, content: "Hello again, Bob",
    });
    const edited = await waitForMessage(bob, group, (m) => m.messageIdHex === hello.messageIdHex && m.plaintext === "Hello again, Bob", "the edit");
    expect(edited.edit?.editCount).toBe(1);
  });

  await test.step("Alice deletes a message", async () => {
    const sent = await command<{ messageIdHex: string }>(alice, "send_text_with_client_token", {
      scopeId: aliceScope, groupIdHex: group, text: "Gone soon", tags: [], clientToken: clientToken(),
    });
    const atBob = await waitForMessage(bob, group, (m) => m.plaintext === "Gone soon", "the message to delete");
    await waitForMessage(alice, group, (m) => m.messageIdHex === sent.messageIdHex && m.direction === "sent", "it sent");
    await command(alice, "delete_message", {
      scopeId: aliceScope, groupIdHex: group, targetMessageIdHex: sent.messageIdHex,
    });
    await waitForMessage(bob, group, (m) => m.messageIdHex === atBob.messageIdHex && m.deleted, "the deletion");
    await alice.shot("6-after-delete");
    await bob.shot("6-after-delete");
  });
});

test("a group: created with a member, renamed, and left by the member", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const bobNpub = await ownNpub(bob);
  await waitUntilReachable(bob);

  await test.step("Alice creates a group with Bob", async () => {
    const { page } = alice;
    await page.getByTestId("new-chat").click();
    await page.getByTestId("new-chat-new-group").click();
    const sheet = page.getByTestId("new-group-sheet");
    // A pasted npub is chosen at once.
    await sheet.getByTestId("people-search").fill(bobNpub);
    await expect(sheet.locator('[data-testid^="chosen-"]')).toContainText("Bob");
    await sheet.getByTestId("new-group-next").click();
    await sheet.getByTestId("group-name").fill("Walkers");
    await alice.shot("7-new-group");
    await sheet.getByTestId("create-group").click();
    await expect(sheet).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("chat-title")).toHaveText("Walkers");
  });

  await test.step("Bob accepts", async () => {
    await expect(chatRow(bob.page, "Walkers")).toBeVisible({ timeout: 60_000 });
    await bob.shot("8-group-invitation");
    await acceptInvitation(bob, "Walkers");
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Walkers");
  });

  await test.step("Alice renames the group, Bob sees the new name", async () => {
    const { page } = alice;
    await page.getByTestId("open-group-details").click();
    await page.getByTestId("group-details-edit").click();
    await page.getByTestId("edit-group-name").fill("Night walkers");
    await page.getByTestId("edit-group-save").click();
    await expect(page.getByTestId("group-details-name")).toHaveText("Night walkers", { timeout: 60_000 });
    await expect(chatRow(bob.page, "Night walkers")).toBeVisible({ timeout: 60_000 });
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Night walkers");
    await alice.shot("9-renamed");
    await bob.shot("9-renamed");
  });

  await test.step("Bob leaves, Alice sees it", async () => {
    const { page } = bob;
    await page.getByTestId("open-group-details").click();
    await page.getByTestId("group-leave").click();
    await page.getByTestId("leave-confirm").getByTestId("confirm").click();
    await expect(chatRow(page, "Night walkers")).toHaveCount(0, { timeout: 60_000 });
    await expect(chatRow(alice.page, "Night walkers")).toContainText("Bob left", { timeout: 60_000 });
    await alice.shot("10-left");
    await bob.shot("10-left");
  });
});
