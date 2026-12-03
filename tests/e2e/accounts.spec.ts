// SPDX-License-Identifier: AGPL-3.0-only
// Onboarding and sign-in: a new account that others can find, a second account in the same app, signing out and in again
// with the account's key, each with what the other person's app shows. See docs/e2e.md.
import { START_TIMEOUT_MS, expect, test } from "./fixtures.ts";
import { answerDiagnostics, chatRow, copyKey, createAccount, openChats, ownNpub, sees, send, signIn, startChat, waitUntilReachable } from "./steps.ts";

test("a new account can be found by the other app at once, with the name it was given", async ({ alice, bob }) => {
  await test.step("Welcome, then a profile with a name", async () => {
    await expect(alice.page.getByTestId("welcome")).toBeVisible();
    await alice.shot("accounts-1-welcome");
    await alice.page.getByTestId("create-account").click();
    await alice.page.getByTestId("name").fill("Alice");
    await alice.shot("accounts-2-create-profile");
    await alice.page.getByTestId("continue").click();
    await expect(alice.page.getByTestId("shell")).toBeVisible({ timeout: START_TIMEOUT_MS });
  });
  await test.step("the new device asks about diagnostics once, sharing off; Done answers no", async () => {
    const prompt = alice.page.getByTestId("diagnostics-prompt");
    await expect(prompt).toBeVisible();
    await expect(prompt.getByTestId("share-usage")).toHaveAttribute("aria-checked", "false");
    await alice.shot("accounts-2b-diagnostics");
    await answerDiagnostics(alice.page);
    await expect(prompt).toHaveCount(0);
  });
  await createAccount(bob);

  // What she writes about herself is set on the profile page afterwards (profiles.spec.ts): sign-up asks only the name.
  await test.step("Bob finds her by her npub, with her name", async () => {
    const npub = await ownNpub(alice);
    await waitUntilReachable(alice);
    await bob.page.getByTestId("new-chat").click();
    const sheet = bob.page.getByTestId("new-chat-sheet");
    await sheet.getByTestId("people-search").fill(npub);
    const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: "Alice" });
    await expect(found).toBeVisible();
    await bob.shot("accounts-3-found");
    await found.click();
    await expect(sheet).toHaveCount(0);
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alice");
    await bob.page.getByTestId("open-profile").click();
    await expect(bob.page.getByTestId("profile-sheet")).toContainText("Alice");
    await expect(bob.page.getByTestId("profile-sheet").getByTestId("profile-about")).toHaveCount(0);
  });
});

test("a second account in the same app: its own chats, and switching between the two", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await startChat(bob, alice);
  await send(bob, "For Alice");
  await expect(chatRow(alice.page, "Bob")).toBeVisible();

  await test.step("Alice adds a second profile, Alma", async () => {
    await alice.page.getByTestId("rail-settings").click();
    await alice.page.getByTestId("add-profile").click();
    const sheet = alice.page.getByTestId("add-profile-sheet");
    await sheet.getByTestId("create-account").click();
    await sheet.getByTestId("name").fill("Alma");
    await alice.shot("accounts-4-second-profile");
    await sheet.getByTestId("continue").click();
    // An account's setup, as in createAccount.
    await expect(sheet).toHaveCount(0, { timeout: START_TIMEOUT_MS });
    await expect(alice.page.getByTestId("account-summary").first()).toContainText("Alma");
  });

  await test.step("Alma has none of Alice's chats, and Bob can start one with her", async () => {
    await openChats(alice);
    await expect(alice.page.getByTestId("new-chat")).toBeVisible();
    await expect(chatRow(alice.page, "Bob")).toHaveCount(0);
    const npub = await ownNpub(alice);
    await bob.page.getByTestId("new-chat").click();
    const sheet = bob.page.getByTestId("new-chat-sheet");
    await sheet.getByTestId("people-search").fill(npub);
    const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: "Alma" });
    await expect(found).toBeVisible();
    await found.click();
    await expect(sheet).toHaveCount(0);
    await expect(bob.page.getByTestId("chat-title")).toHaveText("Alma");
    await send(bob, "For Alma");
    await expect(chatRow(alice.page, "Bob")).toBeVisible();
    await chatRow(alice.page, "Bob").click();
    await alice.page.getByTestId("accept-invitation").click();
    await sees(alice, "For Alma");
    await send(alice, "Alma here");
    await sees(bob, "Alma here");
    await bob.shot("accounts-5-two-chats");
  });

  await test.step("back as Alice: her chat with Bob, and not Alma's", async () => {
    await alice.page.getByTestId("rail-settings").click();
    await alice.page.getByTestId("switch-profile").click();
    await alice.page.getByTestId("switcher").locator('[data-testid^="profile-"]').filter({ hasText: "Alice" }).click();
    await expect(alice.page.getByTestId("switcher")).toHaveCount(0);
    await expect(alice.page.getByTestId("account-summary").first()).toContainText("Alice");
    await openChats(alice);
    await chatRow(alice.page, "Bob").click();
    await alice.page.getByTestId("accept-invitation").click();
    await sees(alice, "For Alice");
    await expect(alice.page.getByTestId("timeline-row").filter({ hasText: "For Alma" })).toHaveCount(0);
    await send(alice, "Alice here");
    // Bob has the chat with Alma open: Alice's answer is in the other row of his list.
    await expect(chatRow(bob.page, "Alice")).toContainText("Alice here");
    await alice.shot("accounts-6-switched");
  });
});

test("signing out keeps the chats, and signing in again with the key brings the account back", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  await startChat(alice, bob);
  await bob.page.getByTestId("chats").locator("button.chat-open").first().click();
  await bob.page.getByTestId("accept-invitation").click();
  await send(alice, "Before I sign out");
  await sees(bob, "Before I sign out");
  const key = await copyKey(alice);

  await test.step("Alice signs out: the app is back at Welcome", async () => {
    await alice.page.getByTestId("sign-out").click();
    await alice.shot("accounts-7-sign-out");
    await alice.page.getByTestId("leave-sheet").getByTestId("leave-confirm").click();
    await expect(alice.page.getByTestId("welcome")).toBeVisible();
  });

  await test.step("Bob writes while she is away", async () => {
    await send(bob, "Are you gone?");
  });

  await test.step("she signs in with her key: the chat and both messages are there, and she can answer", async () => {
    await signIn(alice, key);
    await alice.shot("accounts-8-signed-in");
    await chatRow(alice.page, "Bob").click();
    await sees(alice, "Before I sign out");
    await sees(alice, "Are you gone?");
    await send(alice, "Back again");
    await sees(bob, "Back again");
    await alice.shot("accounts-9-back");
  });
});
