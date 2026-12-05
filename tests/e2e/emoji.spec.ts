// SPDX-License-Identifier: AGPL-3.0-only
// Emoji: picked in one app's emoji picker, as a message and as a reaction, and shown in the other. Stickers and custom
// emoji need pictures from a media server: see the table in docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { directChat, openMenu, row, rows } from "./steps.ts";

test("emoji: one from the picker as a message, and one as a reaction", async ({ alice, bob }) => {
  await directChat(alice, bob);

  await test.step("Alice picks an emoji in the tray under the composer and sends it", async () => {
    await alice.page.getByTestId("emoji-button").click();
    const tray = alice.page.getByTestId("composer-tray");
    await tray.getByTestId("emoji-search").fill("rocket");
    await tray.locator('[data-testid="emoji-cell"][data-emoji="🚀"]').click();
    const field = alice.page.getByTestId("composer-text");
    await expect(field).toHaveValue("🚀");
    await alice.shot("emoji-1-picker");
    await alice.page.getByTestId("composer-send").click();
    await expect(rows(alice.page).getByTestId("standalone-emoji")).toContainText("🚀");
  });

  await test.step("Bob sees it large, without a bubble", async () => {
    await expect(rows(bob.page).getByTestId("standalone-emoji")).toContainText("🚀");
    await bob.shot("emoji-2-received");
  });

  await test.step("Bob reacts to Alice's greeting with an emoji from the whole picker", async () => {
    await openMenu(bob.page, row(bob.page, "Hello Bob"));
    await bob.page.getByTestId("action-menu").getByTestId("more-reactions").click();
    const sheet = bob.page.getByTestId("emoji-sheet");
    await sheet.getByTestId("emoji-search").fill("party popper");
    await sheet.locator('[data-testid="emoji-cell"][data-emoji="🎉"]').click();
    await expect(sheet).toHaveCount(0);
    await expect(row(bob.page, "Hello Bob").getByTestId("reaction")).toContainText("🎉");
    const atAlice = row(alice.page, "Hello Bob").getByTestId("reaction");
    await expect(atAlice).toContainText("🎉");
    await expect(atAlice).toHaveAttribute("aria-pressed", "false");
    await alice.shot("emoji-3-reaction");
  });

  await test.step("Alice looks at who reacted", async () => {
    // The button is for the keyboard; a finger holds the reaction.
    await row(alice.page, "Hello Bob").getByTestId("who-reacted").focus();
    await alice.page.keyboard.press("Enter");
    const sheet = alice.page.getByTestId("reactions-sheet");
    await expect(sheet.getByTestId("reactor")).toHaveCount(1);
    await expect(sheet.getByTestId("reactor")).toContainText("Bob");
  });
});
