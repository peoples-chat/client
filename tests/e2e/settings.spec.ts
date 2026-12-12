// SPDX-License-Identifier: AGPL-3.0-only
// Settings: those that are one app's own and change nothing for the other person, and deleting a profile, which the
// other person does see. A changed profile is in profiles.spec.ts, a group's timer in groups.spec.ts. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { chatRow, createAccount, createGroup, directChat, openChats, openSettings, ownNpub, sees, send, timelineRow } from "./steps.ts";

test("language and theme are this app's own: the other app stays as it was, and messages go on", async ({ alice, bob }) => {
  await directChat(alice, bob);

  await test.step("Alice chooses German and the dark theme", async () => {
    await openSettings(alice, "appearance");
    await alice.page.getByTestId("theme").getByRole("radio", { name: "Dark" }).click();
    await expect(alice.page.locator("html")).toHaveAttribute("data-theme", "dark");
    await alice.page.getByTestId("language").click();
    await alice.page.getByTestId("languages").getByRole("radio", { name: "Deutsch" }).click();
    await expect(alice.page.locator("html")).toHaveAttribute("lang", "de");
    await alice.page.keyboard.press("Escape");
    await expect(alice.page.getByTestId("list").getByRole("heading", { level: 1 })).toHaveText("Einstellungen");
    await alice.shot("settings-1-german-dark");
  });

  await test.step("Bob's app is still English and light, and they still talk", async () => {
    await expect(bob.page.locator("html")).toHaveAttribute("lang", "en");
    await expect(bob.page.locator("html")).not.toHaveAttribute("data-theme", "dark");
    await expect(bob.page.getByTestId("rail-profile")).toHaveAccessibleName(/^Settings and profile/);
    await openChats(alice);
    await send(alice, "Guten Tag");
    await sees(bob, "Guten Tag");
    await send(bob, "Good day");
    await sees(alice, "Good day");
    await bob.shot("settings-1-german-dark");
  });
});

test("deleting a profile leaves its chats: the other person sees that, and cannot start a new chat", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await createGroup(bob, [alice], "Book club");
  await send(alice, "My last words here");
  await sees(bob, "My last words here");
  const npub = await ownNpub(alice);

  await test.step("Alice deletes her profile, after typing its name", async () => {
    // "Delete my profile", on Advanced, the home's last row (#530).
    await openSettings(alice, "advanced");
    await alice.page.getByTestId("delete-profile").click();
    const sheet = alice.page.getByTestId("leave-sheet");
    await expect(sheet.getByTestId("leave-confirm")).toBeDisabled();
    await sheet.getByTestId("confirm-name").fill("Alice");
    await alice.shot("settings-2-delete-profile");
    await sheet.getByTestId("leave-confirm").click();
    await expect(alice.page.getByTestId("welcome")).toBeVisible();
  });

  await test.step("Bob's group says that she left", async () => {
    await expect(timelineRow(bob.page, "Alice left")).toBeVisible();
    await expect(chatRow(bob.page, "Book club")).toContainText("Alice left");
    // MDK's count has Bob himself in it, as after a member leaves in groups.spec.ts.
    await expect(bob.page.getByTestId("chat-secondary")).toContainText("1 member");
    await bob.shot("settings-3-left");
  });

  await test.step("and a new chat with her cannot be started: she has to be invited again", async () => {
    await bob.page.getByTestId("new-chat").click();
    const sheet = bob.page.getByTestId("new-chat-sheet");
    await sheet.getByTestId("people-search").fill(npub);
    const found = sheet.locator('[data-testid^="person-"]').first();
    await expect(found).toBeVisible();
    await found.click();
    await expect(sheet.locator('[data-testid^="start-prompt-"]')).toBeVisible();
    await bob.shot("settings-4-unreachable");
  });
});
