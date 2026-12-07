// SPDX-License-Identifier: AGPL-3.0-only
// Safety: blocking a person, and reporting a message to a group's admins, with what each side then shows. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import {
  choose,
  chatRow,
  createAccount,
  createGroup,
  directChat,
  openChats,
  openMenu,
  openSettings,
  row,
  sees,
  send,
} from "./steps.ts";

test("blocking: the blocked person's messages are gone for who blocked, and come back with the unblock", async ({ alice, bob }) => {
  await directChat(alice, bob);
  await send(alice, "Buy my coins");
  await sees(bob, "Buy my coins");
  // Bob's own message stays when hers are hidden: a row with no message left says "No messages yet" first, as White
  // Noise's ChatRow.previewPresentation does.
  await send(bob, "Who is this?");
  await sees(alice, "Who is this?");

  await test.step("Bob blocks Alice from her details", async () => {
    // A message's menu has no Block: it is in the person's details (5.2.s, #1058), as White Noise's ContactDetails.
    await openMenu(bob.page, row(bob.page, "Buy my coins"));
    await expect(bob.page.getByTestId("action-menu").getByTestId("action-block")).toHaveCount(0);
    await bob.page.keyboard.press("Escape");
    await expect(bob.page.getByTestId("action-menu")).toBeHidden();
    await bob.page.getByTestId("open-details").click();
    const details = bob.page.getByTestId("chat-details");
    await details.getByTestId("block-toggle").click();
    await bob.page.getByTestId("block-dialog").getByTestId("block-confirm").click();
    await expect(details.getByTestId("block-toggle")).toHaveText("Unblock");
    await bob.page.getByTestId("details-close").click();
    await expect(details).toHaveCount(0);
    await expect(bob.page.getByTestId("blocked-conversation")).toBeVisible();
    await expect(bob.page.getByTestId("composer-text")).toHaveCount(0);
    await expect(row(bob.page, "Buy my coins")).toHaveCount(0);
    await expect(chatRow(bob.page, "Alice")).toContainText("You blocked this user");
    await bob.shot("safety-1-blocked");
  });

  await test.step("Alice is not told: she can still write, and Bob's app shows none of it", async () => {
    await expect(alice.page.getByTestId("composer-text")).toBeVisible();
    await send(alice, "Do you read me?");
    await alice.shot("safety-1-blocked");
    // Something Bob's app does show once it arrives: the list of blocked people.
    await openSettings(bob, "blocked");
    await expect(bob.page.getByTestId("blocked-row")).toHaveCount(1);
    await expect(bob.page.getByTestId("blocked-row")).toContainText("Alice");
    await bob.shot("safety-2-blocked-list");
    await openChats(bob);
    await expect(row(bob.page, "Do you read me?")).toHaveCount(0);
    await expect(chatRow(bob.page, "Alice")).not.toContainText("Do you read me?");
  });

  await test.step("Bob unblocks: her messages are there again, also the one from meanwhile, and he can answer", async () => {
    await bob.page.getByTestId("blocked-unblock").click();
    await expect(bob.page.getByTestId("blocked-conversation")).toHaveCount(0);
    await sees(bob, "Buy my coins");
    await sees(bob, "Do you read me?");
    await send(bob, "I do now");
    await sees(alice, "I do now");
    await openSettings(bob, "blocked");
    await expect(bob.page.getByTestId("no-blocked")).toBeVisible();
  });
});

test("reporting: a member reports a message, the admin sees the report and deletes the message for everyone", async ({ alice, bob, carol }) => {
  await Promise.all([createAccount(alice), createAccount(bob), createAccount(carol)]);
  await createGroup(alice, [bob, carol], "Neighbours");
  await send(carol, "Rude words about the neighbours");
  await sees(bob, "Rude words about the neighbours");
  await sees(alice, "Rude words about the neighbours");

  await test.step("Bob reports Carol's message to the admins", async () => {
    await choose(bob.page, row(bob.page, "Rude words about the neighbours"), "report");
    const sheet = bob.page.getByTestId("report-sheet");
    await sheet.getByRole("radio", { name: "Profanity" }).click();
    await sheet.getByTestId("report-explanation").fill("Not how we talk here.");
    await bob.shot("safety-3-report");
    await sheet.getByTestId("report-submit").click();
    await expect(sheet).toHaveCount(0);
  });

  await test.step("Alice, the admin, finds the report with its reason, its reporter and the message", async () => {
    await alice.page.getByTestId("open-group-details").click();
    await alice.page.getByTestId("open-reports").click();
    const report = alice.page.getByTestId("group-reports").getByTestId("report");
    await expect(report).toHaveCount(1);
    await expect(report).toContainText("Profanity");
    await expect(report).toContainText("Not how we talk here.");
    await expect(report.getByTestId("reported-message")).toContainText("Rude words about the neighbours");
    await alice.shot("safety-4-report-queue");
  });

  await test.step("Carol, who is no admin, has no reports to look at", async () => {
    await carol.page.getByTestId("open-group-details").click();
    await expect(carol.page.getByTestId("group-details")).toBeVisible();
    await expect(carol.page.getByTestId("open-reports")).toHaveCount(0);
  });

  await test.step("Alice deletes the reported message: it is gone in everybody's app", async () => {
    await alice.page.getByTestId("group-reports").getByTestId("report-delete").click();
    await alice.page.getByTestId("delete-reported").getByTestId("confirm").click();
    for (const person of [bob, carol]) {
      await expect(person.page.getByTestId("deleted")).toHaveText("This message was deleted by an admin.");
      await expect(row(person.page, "Rude words about the neighbours")).toHaveCount(0);
    }
    await bob.shot("safety-5-deleted-by-admin");
  });
});
