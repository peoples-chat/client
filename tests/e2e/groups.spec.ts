// SPDX-License-Identifier: AGPL-3.0-only
// Groups: invitations, members, admins, removal, leaving, ending, and disappearing messages, each as the other members'
// apps show it. See docs/e2e.md.
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import type { Person } from "./fixtures.ts";
import { chatRow, createAccount, createGroup, row, sees, send, timelineRow } from "./steps.ts";

/** Opens the details of the open group. */
async function openDetails(person: Person) {
  await person.page.getByTestId("open-group-details").click();
  await expect(person.page.getByTestId("group-details")).toBeVisible();
}

/** A member's row in the open details, by the name it shows ("You" for oneself). */
function member(person: Person, name: string): Locator {
  return person.page.getByTestId("group-members").locator('button[data-testid^="member-"], div[data-testid^="member-"]').filter({ hasText: name });
}

/** Chooses from the sheet a tap on a member's row opens (5.3.20). */
async function memberAction(person: Person, name: string, action: "promote" | "demote" | "remove") {
  await member(person, name).click();
  await person.page.getByTestId("member-sheet").getByTestId(`member-sheet-${action}`).click();
}

test("a group of three: invitations, sender names, a new name, an admin, and a removal", async ({ alice, bob, carol }) => {
  await Promise.all([createAccount(alice), createAccount(bob), createAccount(carol)]);
  await createGroup(alice, [bob, carol], "Walkers");
  await alice.shot("groups-1-created");

  await test.step("a message reaches both others, with its sender's name", async () => {
    await send(alice, "Welcome, walkers");
    await sees(bob, "Welcome, walkers");
    await sees(carol, "Welcome, walkers");
    await send(carol, "Hello from Carol");
    await sees(alice, "Hello from Carol");
    await sees(bob, "Hello from Carol");
    await send(bob, "Where do we meet?");
    // Alice looked Bob up when she added him, so she has his name.
    await expect((await sees(alice, "Where do we meet?")).getByTestId("sender")).toHaveText("Bob");
    await sees(carol, "Where do we meet?");
  });

  await test.step("everybody sees the three members", async () => {
    for (const person of [alice, bob, carol]) {
      await expect(person.page.getByTestId("chat-secondary")).toContainText("3 people");
    }
    await openDetails(carol);
    await expect(member(carol, "Alice")).toContainText("Admin");
    await expect(member(carol, "Bob")).toBeVisible();
    await expect(member(carol, "Bob")).not.toContainText("Admin");
    await expect(member(carol, "You")).toBeVisible();
    // Carol's timeline has Bob's name from here on, not from his message's arrival: his first message has MDK ask the
    // relay for his profile among five events with a limit of four, and in one run of five the profile was the one cut
    // (#742). The details look the members up. When #742 is fixed, this goes back to where the message arrives.
    await expect(row(carol.page, "Where do we meet?").getByTestId("sender")).toHaveText("Bob");
    await carol.shot("groups-2-members");
  });

  await test.step("Alice renames the group, the others see the new name", async () => {
    await openDetails(alice);
    await alice.page.getByTestId("group-details-edit").click();
    await alice.page.getByTestId("edit-group-name").fill("Night walkers");
    await alice.page.getByTestId("edit-group-save").click();
    await expect(alice.page.getByTestId("group-details-name")).toHaveText("Night walkers");
    for (const person of [bob, carol]) {
      await expect(chatRow(person.page, "Night walkers")).toBeVisible();
      await expect(person.page.getByTestId("chat-title")).toHaveText("Night walkers");
    }
    await expect(timelineRow(bob.page, "Alice changed the group name to Night walkers")).toBeVisible();
    await bob.shot("groups-3-renamed");
  });

  await test.step("only an admin can change the group: Bob cannot, until Alice makes him one", async () => {
    await openDetails(bob);
    await expect(bob.page.getByTestId("group-details-edit")).toHaveCount(0);
    await memberAction(alice, "Bob", "promote");
    await expect(member(alice, "Bob")).toContainText("Admin");
    await expect(bob.page.getByTestId("group-details-edit")).toBeVisible();
    await expect(member(bob, "You")).toContainText("Admin");
    await expect(member(carol, "Bob")).toContainText("Admin");
    await expect(timelineRow(carol.page, "Alice made Bob an admin")).toBeVisible();
    await bob.shot("groups-4-admin");
  });

  await test.step("the new admin removes Carol: she is out, and Alice sees it", async () => {
    await memberAction(bob, "Carol", "remove");
    await bob.page.getByTestId("remove-confirm").getByTestId("confirm").click();
    await expect(member(bob, "Carol")).toHaveCount(0);
    await expect(member(alice, "Carol")).toHaveCount(0);
    await expect(alice.page.getByTestId("chat-secondary")).toContainText("2 people");
    await expect(timelineRow(alice.page, "Bob removed Carol")).toBeVisible();
    // Carol can no longer write, and what the others write no longer reaches her.
    await expect(carol.page.getByTestId("composer-text")).toHaveCount(0);
    await carol.shot("groups-5-removed");
    await alice.shot("groups-5-removed");
    await send(alice, "Just the two of us");
    await sees(bob, "Just the two of us");
    await expect(row(carol.page, "Just the two of us")).toHaveCount(0);
  });
});

test("a group: a member leaves, and the others see it", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await createGroup(alice, [bob], "Readers");

  await openDetails(bob);
  await bob.page.getByTestId("group-leave").click();
  await bob.page.getByTestId("leave-confirm").getByTestId("confirm").click();
  // The group stays in Bob's list, saying that he left (#978).
  await expect(chatRow(bob.page, "Readers")).toContainText(/You left|Leaving…/);
  await expect(chatRow(alice.page, "Readers")).toContainText("Bob left");
  await expect(timelineRow(alice.page, "Bob left")).toBeVisible();
  await expect(alice.page.getByTestId("chat-secondary")).toContainText("1 person");
  await alice.shot("groups-6-left");
  await bob.shot("groups-6-left");

  await test.step("the chat stays in Bob's list as one he left", async () => {
    await expect(chatRow(bob.page, "Readers")).toContainText("You left");
  });
});

test("a group: disappearing messages, and the group is ended for everyone", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await createGroup(alice, [bob], "Planners");

  await test.step("Alice turns on disappearing messages, Bob sees the timer", async () => {
    await openDetails(alice);
    await alice.page.getByTestId("group-details-timer").click();
    const sheet = alice.page.getByTestId("timer-sheet");
    await sheet.getByRole("radio", { name: "30 seconds" }).click();
    await sheet.getByTestId("timer-save").click();
    // The timer also holds for what is in the chat already: the app asks.
    await alice.page.getByTestId("prune-confirm").getByTestId("confirm").click();
    await expect(sheet).toHaveCount(0);
    await expect(alice.page.getByTestId("group-details-timer")).toContainText("30 seconds");
    await expect(timelineRow(bob.page, "set disappearing messages to 30 seconds")).toBeVisible();
    await expect(bob.page.getByTestId("chat-timer")).toBeVisible();
    await openDetails(bob);
    await expect(bob.page.getByTestId("group-details-timer")).toContainText("30 seconds");
    // Alice by her name, as the timeline calls her, not by her key.
    await expect(member(bob, "Alice")).toBeVisible();
    await bob.shot("groups-7-timer");
  });

  await test.step("a message is gone from both apps half a minute later", async () => {
    await send(alice, "This will disappear");
    await sees(bob, "This will disappear");
    await expect(row(bob.page, "This will disappear")).toHaveCount(0);
    await expect(row(alice.page, "This will disappear")).toHaveCount(0);
    await expect(chatRow(bob.page, "Planners")).not.toContainText("This will disappear");
  });

  await test.step("Alice ends the group, Bob can no longer write", async () => {
    await alice.page.getByTestId("group-end").click();
    await alice.page.getByTestId("end-confirm").getByTestId("confirm").click();
    await expect(bob.page.getByTestId("composer-text")).toHaveCount(0);
    await expect(bob.page.getByTestId("group-ending-notice")).toBeVisible();
    await expect(alice.page.getByTestId("composer-text")).toHaveCount(0);
    await alice.shot("groups-8-ended");
    await bob.shot("groups-8-ended");
  });
});
