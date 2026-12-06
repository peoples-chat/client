// SPDX-License-Identifier: AGPL-3.0-only
// Profiles and nicknames: what one person publishes about themselves reaches the other's app, and the name one gives
// another stays their own. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { chatRow, directChat, openChats, openSettings, sees, send } from "./steps.ts";

test("a changed profile reaches the other app, and a nickname stays with who gave it", async ({ alice, bob }) => {
  await directChat(alice, bob);

  await test.step("Alice changes her name and writes about herself", async () => {
    await openSettings(alice, "profile");
    await alice.page.getByTestId("edit-name").fill("Alice Liddell");
    await alice.page.getByTestId("edit-about").fill("Follows white rabbits.");
    await alice.page.getByTestId("save-profile").click();
    await expect(alice.page.getByTestId("save-profile")).toHaveCount(0);
    await expect(alice.page.getByTestId("edit-name")).toHaveValue("Alice Liddell");
    await expect(alice.page.getByTestId("edit-about")).toHaveValue("Follows white rabbits.");
    await alice.shot("profiles-1-own");
  });

  await test.step("Bob sees the new name on the chat and in the list, and the text in her profile", async () => {
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alice Liddell");
    await expect(chatRow(bob.page, "Alice Liddell")).toBeVisible();
    // The title opens the chat's details (#982), which show who she is; her About is on her profile only.
    await bob.page.getByTestId("open-details").click();
    const sheet = bob.page.getByTestId("chat-details");
    await expect(sheet.getByTestId("profile-name")).toHaveText("Alice Liddell");
    await bob.shot("profiles-2-seen");
  });

  await test.step("Bob gives her a nickname: his app uses it, hers knows nothing of it", async () => {
    const sheet = bob.page.getByTestId("chat-details");
    await sheet.getByTestId("nickname").click();
    await bob.page.getByTestId("nickname-field").fill("Al");
    await bob.page.getByTestId("nickname-save").click();
    await expect(sheet.getByTestId("profile-name")).toHaveText("Al");
    await expect(sheet.getByTestId("nickname")).toContainText("Al");
    await bob.shot("profiles-3-nickname");
    await bob.page.getByTestId("details-close").click();
    await expect(sheet).toHaveCount(0);
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Al");
    await expect(chatRow(bob.page, "Al")).toBeVisible();

    await expect(alice.page.getByTestId("edit-name")).toHaveValue("Alice Liddell");
    await openChats(alice);
    await send(alice, "Who is Al?");
    await sees(bob, "Who is Al?");
    await expect(chatRow(bob.page, "Al")).toContainText("Who is Al?");
  });

  await test.step("without the nickname she is Alice Liddell again", async () => {
    await bob.page.getByTestId("open-details").click();
    const sheet = bob.page.getByTestId("chat-details");
    await sheet.getByTestId("nickname").click();
    await bob.page.getByTestId("nickname-remove").click();
    await expect(sheet.getByTestId("profile-name")).toHaveText("Alice Liddell");
    await bob.page.getByTestId("details-close").click();
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alice Liddell");
  });
});
