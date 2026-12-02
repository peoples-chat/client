// SPDX-License-Identifier: AGPL-3.0-only
// Search: what the other wrote is found in the chat and across all chats, and a result opens the chat at its message.
// See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { createGroup, directChat, row, sees, send, timelineRow } from "./steps.ts";
test("search: in the chat and in all messages, for what the other person wrote", async ({ alice, bob }) => {
  const direct = await directChat(alice, bob);
  await send(alice, "The picnic is on Saturday");
  await send(alice, "Bring an umbrella, just in case");
  await sees(bob, "Bring an umbrella, just in case");
  await send(bob, "Saturday works for me");
  await sees(alice, "Saturday works for me");

  await test.step("in the chat, Bob finds both messages with the word and steps between them", async () => {
    await bob.page.getByTestId("open-conversation-search").click();
    await bob.page.getByTestId("conversation-search-field").fill("saturday");
    const status = bob.page.getByTestId("conversation-search-status");
    await expect(status).toHaveText(/of 2$/);
    const first = await status.textContent();
    await bob.shot("search-1-in-chat");
    await bob.page.getByTestId("conversation-search-previous").click();
    await expect(status).not.toHaveText(first ?? "");
    await expect(status).toHaveText(/of 2$/);
    await bob.page.getByTestId("conversation-search-field").fill("giraffe");
    await expect(status).toHaveText("No matches");
    await bob.page.getByTestId("conversation-search-close").click();
    await expect(bob.page.getByTestId("conversation-search")).toHaveCount(0);
  });

  await test.step("in a second chat, the search of all messages finds Alice's message and opens the first chat at it", async () => {
    await createGroup(bob, [alice], "Picnic planners");
    await send(bob, "Nothing about the weather here");
    await bob.page.getByTestId("open-global-search").click();
    const search = bob.page.getByTestId("global-search");
    await search.getByTestId("global-search-field").fill("umbrella");
    const results = search.getByTestId("global-search-results").locator('[data-testid^="global-search-result-"]');
    await expect(results).toHaveCount(1);
    await expect(results).toContainText("Alice");
    await expect(results).toContainText("Bring an umbrella, just in case");
    await bob.shot("search-2-all-messages");
    await results.click();
    await expect(search).toHaveCount(0);
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alice");
    await expect(row(bob.page, "Bring an umbrella, just in case")).toBeInViewport();
  });

  await test.step("Alice finds what Bob wrote, and nothing for a word nobody used", async () => {
    // By its id: the group's row names Bob too, as the sender of its last message.
    await alice.page.getByTestId(`chat-${direct}`).click();
    await alice.page.getByTestId("open-global-search").click();
    const search = alice.page.getByTestId("global-search");
    await search.getByTestId("global-search-field").fill("works for me");
    const results = search.getByTestId("global-search-results").locator('[data-testid^="global-search-result-"]');
    await expect(results).toHaveCount(1);
    await expect(results).toContainText("Saturday works for me");
    await search.getByTestId("global-search-field").fill("giraffe");
    await expect(search.getByTestId("global-search-empty")).toBeVisible();
    await alice.page.keyboard.press("Escape");
    await expect(timelineRow(alice.page, "Saturday works for me")).toBeVisible();
  });
});
