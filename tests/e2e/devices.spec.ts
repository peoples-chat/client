// SPDX-License-Identifier: AGPL-3.0-only
// Linked devices: one account in two apps. The second is linked by QR code (flow A; devices link by code only, #473);
// then both show the same chats, and a third person sees one sender. See docs/e2e.md.
import { expect, test } from "./fixtures.ts";
import { chatRow, createAccount, linkByCode, openChats, openSettings, row, sees, send, startChat } from "./steps.ts";

test("a second device of one account: linked with the code, then both have the chats and the messages", async ({ alice, bob, carol }) => {
  // Carol's app is Alice's laptop here: it never makes an account of its own.
  const laptop = carol;
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const group = await startChat(alice, bob);
  // By name: "Note to self" is the first row of a new account.
  await chatRow(bob.page, "Alice").click();
  await bob.page.getByTestId("accept-invitation").click();
  await send(alice, "Written on the phone");
  await sees(bob, "Written on the phone");

  await test.step("the laptop shows its code, the phone scans it, and both are linked", async () => {
    await linkByCode(alice, laptop, (step, who) => who.shot(`devices-${step}`));
  });

  await test.step("each lists the other device", async () => {
    await openSettings(alice, "devices");
    await expect(alice.page.getByTestId("device-row")).toHaveCount(1);
    // A computer names itself so until the user renames it.
    await expect(alice.page.getByTestId("device-row")).toContainText("Computer");
    await openSettings(laptop, "devices");
    const back = laptop.page.getByTestId("subpage-back");
    if (await back.isVisible()) await back.click();
    await expect(laptop.page.getByTestId("this-device")).toContainText("Computer");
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
