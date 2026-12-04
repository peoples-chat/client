// SPDX-License-Identifier: AGPL-3.0-only
// Requests: an invitation as the invited person's app shows it, what can be read before answering, and both answers as
// the inviter's app shows them. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { chatRow, createAccount, createGroup, ownNpub, sees, send, startChat, timelineRow, waitUntilReachable } from "./steps.ts";

test("an invitation: read before answering, then accepted", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const group = await startChat(alice, bob);
  await send(alice, "Please join me here");

  const invited = bob.page.getByTestId(`chat-${group}`);
  await test.step("Bob's list marks the chat as an invitation", async () => {
    await expect(invited).toBeVisible();
    await expect(invited).toContainText("Wants to chat with you");
    await expect(invited.getByText("Request", { exact: true })).toBeVisible();
    await bob.shot("requests-1-row");
  });

  await test.step("he reads what was written, and can only answer", async () => {
    await invited.click();
    await expect(bob.page.getByTestId("invitation")).toBeVisible();
    await expect(bob.page.getByTestId("invitation-text")).toContainText("Accept to reply.");
    await expect(bob.page.getByTestId("invitation-text")).toContainText("won't know you've seen this.");
    // Bob follows nobody.
    await expect(bob.page.getByTestId("chat-secondary")).toHaveText("Not in your contacts");
    await expect(bob.page.getByTestId("block-request")).toBeVisible();
    await expect(timelineRow(bob.page, "Please join me here")).toBeVisible();
    await expect(bob.page.getByTestId("composer-text")).toHaveCount(0);
    await expect(bob.page.getByTestId("action-row")).toHaveCount(0);
    await bob.shot("requests-2-invitation");
  });

  await test.step("he accepts: the composer is there, and Alice gets his answer", async () => {
    await bob.page.getByTestId("accept-invitation").click();
    await expect(bob.page.getByTestId("invitation")).toHaveCount(0);
    await expect(invited.getByText("Request", { exact: true })).toHaveCount(0);
    await send(bob, "Here I am");
    await sees(alice, "Here I am");
    await alice.shot("requests-3-accepted");
  });
});

test("an invitation to a group is declined: it leaves the list, and the inviter's group is as it was", async ({ alice, bob, carol }) => {
  await Promise.all([createAccount(alice), createAccount(bob), createAccount(carol)]);
  await createGroup(alice, [bob], "Gardeners");

  await test.step("Alice also invites Carol, who declines", async () => {
    // A second group with Carol alone: the app has no screen to add a member to an existing group yet (#924).
    const npub = await ownNpub(carol);
    await waitUntilReachable(carol);
    await alice.page.getByTestId("new-chat").click();
    await alice.page.getByTestId("new-chat-new-group").click();
    const sheet = alice.page.getByTestId("new-group-sheet");
    await sheet.getByTestId("people-search").fill(npub);
    await expect(sheet.locator('[data-testid^="chosen-"]')).toHaveCount(1);
    await sheet.getByTestId("new-group-next").click();
    await sheet.getByTestId("group-name").fill("Bakers");
    await sheet.getByTestId("create-group").click();
    await expect(sheet).toHaveCount(0);
    // The count has the account itself in it: Carol is a member from the invitation on.
    await expect(alice.page.getByTestId("chat-title")).toHaveText("Bakers");
    await expect(alice.page.getByTestId("chat-secondary")).toContainText("2 members");

    await expect(chatRow(carol.page, "Bakers")).toBeVisible();
    await chatRow(carol.page, "Bakers").click();
    await expect(carol.page.getByTestId("invitation")).toBeVisible();
    await carol.page.getByTestId("decline-invitation").click();
    await expect(chatRow(carol.page, "Bakers")).toHaveCount(0);
    await carol.shot("requests-4-declined");
  });

  await test.step("a decline is a leave: Alice's app no longer counts Carol, and nothing reaches Carol", async () => {
    // Declining publishes Carol's leave, which Alice's app commits by itself (MDK's auto-committer), as in White Noise.
    await expect(alice.page.getByTestId("chat-title")).toHaveText("Bakers");
    await expect(alice.page.getByTestId("chat-secondary")).toContainText("1 member");
    await send(alice, "Anyone baking?");
    await expect(chatRow(carol.page, "Bakers")).toHaveCount(0);
    await alice.shot("requests-4-declined");
    // The group's details, too: Alice alone.
    await alice.page.getByTestId("open-group-details").click();
    const details = alice.page.getByTestId("group-details");
    // The count under the name, as the design draws it since #984.
    await expect(details.getByTestId("group-details-count")).toHaveText("1 member");
    await expect(details.getByTestId("group-members").locator('[data-testid^="member-"]')).toHaveCount(1);
    await alice.shot("requests-4-declined-details");
  });

  await test.step("the group Bob accepted is untouched", async () => {
    await chatRow(alice.page, "Gardeners").click();
    await send(alice, "Bob is still here");
    await sees(bob, "Bob is still here");
  });
});
