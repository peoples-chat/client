// SPDX-License-Identifier: AGPL-3.0-only
// Linked devices: one account in two apps. The second signs in with the account's key and asks to be linked, the first
// compares the code and links it; then both show the same chats, and a third person sees one sender. See docs/e2e.md.
import { expect, START_TIMEOUT_MS, test } from "./fixtures.ts";
import { chatRow, copyKey, createAccount, openChats, openSettings, row, sees, send, signIn, startChat } from "./steps.ts";

test("a second device of one account: linked with the code, then both have the chats and the messages", async ({ alice, bob, carol }) => {
  // Carol's app is Alice's laptop here: it never makes an account of its own.
  const laptop = carol;
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const group = await startChat(alice, bob);
  await bob.page.getByTestId("chats").locator("button.chat-open").first().click();
  await bob.page.getByTestId("accept-invitation").click();
  await send(alice, "Written on the phone");
  await sees(bob, "Written on the phone");
  const key = await copyKey(alice);

  await test.step("the laptop signs in with Alice's key", async () => {
    await signIn(laptop, key);
    await laptop.shot("devices-1-signed-in");
  });

  await test.step("it asks to be linked and shows a code", async () => {
    // Once it sees the account's other device, a device just set up offers the link over its chat list (#945), as White
    // Noise's ChatsListView does; its Link This Device starts the link. Without the offer, it is in the settings.
    const offer = laptop.page.getByTestId("new-device-offer");
    const offered = await offer.waitFor({ timeout: 60_000 }).then(
      () => true,
      () => false,
    );
    if (offered) {
      await offer.getByTestId("confirm").click();
    } else {
      await openSettings(laptop, "devices");
      // Linking this device is under Advanced (#974, board 1.9.1).
      await laptop.page.getByTestId("open-devices-advanced").click();
      await laptop.page.getByTestId("link-this-device").click();
      await laptop.page.getByTestId("new-device-link").getByTestId("start-linking").click();
    }
    // The code comes once the phone has answered over the relay: on a loaded machine that took over two minutes.
    await expect(laptop.page.getByTestId("emoji-code")).toBeVisible({ timeout: START_TIMEOUT_MS });
    await laptop.shot("devices-2-code");
  });

  await test.step("the phone shows the request with the same code, and links the laptop", async () => {
    // The request comes to the phone wherever it is, as White Noise's MainView presents it.
    const sheet = alice.page.getByTestId("approve-link");
    await expect(sheet.getByTestId("emoji-code")).toBeVisible();
    const onLaptop = (await laptop.page.getByTestId("emoji-code").textContent())?.trim();
    expect(onLaptop).toBeTruthy();
    await expect(sheet.getByTestId("emoji-code")).toHaveText(onLaptop ?? "");
    await sheet.getByTestId("new-device-name").fill("Laptop");
    await alice.shot("devices-3-approve");
    await sheet.getByTestId("link-device").click();
    await laptop.page.getByTestId("they-match").click();
    await expect(laptop.page.getByTestId("link-done")).toBeVisible();
    await laptop.page.getByTestId("link-done").click();
    await expect(sheet.getByTestId("approve-done")).toBeVisible();
    await sheet.getByTestId("approve-done").click();
  });

  await test.step("each lists the other device", async () => {
    await openSettings(alice, "devices");
    await expect(alice.page.getByTestId("device-row")).toHaveCount(1);
    await expect(alice.page.getByTestId("device-row")).toContainText("Laptop");
    await openSettings(laptop, "devices");
    const back = laptop.page.getByTestId("subpage-back");
    if (await back.isVisible()) await back.click();
    await expect(laptop.page.getByTestId("this-device")).toContainText("Laptop");
    await expect(laptop.page.getByTestId("device-row")).toHaveCount(1);
    await alice.shot("devices-4-list");
    await laptop.shot("devices-4-list");
  });

  await test.step("the laptop has the chat with Bob, with what was written before it was linked", async () => {
    await openChats(laptop);
    const atLaptop = laptop.page.getByTestId(`chat-${group}`);
    await expect(atLaptop).toContainText("Written on the phone");
    // The link brings the chat, not Bob's profile: the list fetches it, and names him as the phone does (#971).
    await expect(atLaptop).toContainText(bob.name);
    await expect(atLaptop).not.toContainText("Unknown user");
    await laptop.shot("devices-5-named");
    await atLaptop.click();
    await sees(laptop, "Written on the phone");
    await laptop.shot("devices-5-history");
  });

  await test.step("Bob's next message reaches both, and an answer from the laptop is Alice's on all three", async () => {
    await openChats(alice);
    await chatRow(alice.page, "Bob").click();
    await send(bob, "Which device are you on?");
    await sees(alice, "Which device are you on?");
    await sees(laptop, "Which device are you on?");
    await send(laptop, "The laptop now");
    const atBob = await sees(bob, "The laptop now");
    await expect(atBob.getByTestId("message")).toHaveAccessibleName("Message from Alice");
    const onPhone = await sees(alice, "The laptop now");
    await expect(onPhone.getByTestId("message")).toHaveAccessibleName("Your message");
    await expect(row(bob.page, "The laptop now")).toHaveCount(1);
    await alice.shot("devices-6-both");
    await bob.shot("devices-6-both");
  });
});
