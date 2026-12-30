// SPDX-License-Identifier: AGPL-3.0-only
// Polls: asked in one app, answered in the other, with the counts and the voters as each then shows them. See docs/e2e.md.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { command, directChat, scopeOf } from "./steps.ts";

const poll = (page: Page): Locator => page.getByTestId("poll");
const option = (page: Page, label: string): Locator => poll(page).getByTestId("poll-option").filter({ hasText: label });
const count = (page: Page, label: string): Locator => option(page, label).getByTestId("poll-count");

test("a poll: asked by Alice, answered by both, and a changed vote", async ({ alice, bob }) => {
  const group = await directChat(alice, bob);

  await test.step("Alice asks", async () => {
    // The poll composer is under the composer's +, which White Noise offers only where the group takes media
    // (ComposerBar.swift, mediaAvailability); when this was written the tests' apps had no media server
    // (docs/e2e.md). So the poll is sent with the command the composer's Send calls, and everything after it on the
    // screens.
    await expect(alice.page.getByTestId("attach-button")).toBeVisible();
    await command(alice, "create_poll", {
      scopeId: await scopeOf(alice),
      groupIdHex: group,
      question: "Tea or coffee?",
      options: ["Tea", "Coffee"],
      pollType: "singleChoice",
      endsAt: null,
      messageTags: [],
    });
    await expect(poll(alice.page).getByTestId("poll-question")).toHaveText("Tea or coffee?");
    await alice.shot("polls-1-asked");
  });

  await test.step("Bob sees the question and both options, without votes", async () => {
    await expect(poll(bob.page).getByTestId("poll-question")).toHaveText("Tea or coffee?");
    await expect(poll(bob.page).getByTestId("poll-option")).toHaveCount(2);
    await expect(count(bob.page, "Tea")).toHaveText("0");
    await expect(count(bob.page, "Coffee")).toHaveText("0");
  });

  await test.step("Bob votes for tea: Alice counts his vote and sees that it is his", async () => {
    await option(bob.page, "Tea").click();
    await expect(option(bob.page, "Tea")).toHaveAttribute("data-selected", "true");
    await expect(count(alice.page, "Tea")).toHaveText("1");
    await expect(option(alice.page, "Tea")).toHaveAttribute("data-selected", "false");
    await poll(alice.page).getByTestId("view-votes").click();
    const votes = alice.page.getByTestId("poll-votes");
    await expect(votes.getByTestId("poll-group").filter({ hasText: "Tea" }).getByTestId("poll-voter")).toContainText("Bob");
    await alice.shot("polls-2-votes");
    await votes.getByTestId("poll-votes-done").click();
    await expect(votes).toHaveCount(0);
  });

  await test.step("Alice votes for coffee: Bob sees one vote each", async () => {
    await option(alice.page, "Coffee").click();
    await expect(count(bob.page, "Coffee")).toHaveText("1");
    await expect(count(bob.page, "Tea")).toHaveText("1");
    await bob.shot("polls-3-one-each");
  });

  await test.step("Bob changes his mind: both count two for coffee and none for tea", async () => {
    await option(bob.page, "Coffee").click();
    await expect(count(alice.page, "Coffee")).toHaveText("2");
    await expect(count(alice.page, "Tea")).toHaveText("0");
    await expect(count(bob.page, "Coffee")).toHaveText("2");
    await expect(option(bob.page, "Tea")).toHaveAttribute("data-selected", "false");
    await alice.shot("polls-4-changed");
  });
});
