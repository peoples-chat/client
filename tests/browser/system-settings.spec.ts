// SPDX-License-Identifier: AGPL-3.0-only
// The system settings at both widths, light and dark: relays, key packages, notifications, chats and storage, and
// developer tools, with their loading, empty and failed states.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

declare global {
  interface Window {
    chats: Record<string, string>;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/248/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);
const toast = (page: Page) => page.getByTestId("toast");

async function openPage(page: Page, testInfo: TestInfo, id: string, search = "") {
  await page.goto(`/tests/browser/system-settings/index.html?${search}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  // These pages are under More settings (m-settings-more).
  if (underMore.has(id)) await page.getByTestId("settings-more").click();
  await page.getByTestId(`settings-${id}`).click();
  await expect(page.getByTestId(`page-${id}`)).toBeVisible();
}

const underMore = new Set(["notifications", "storage", "relays", "quarantined", "diagnostics", "developer"]);

/** Boards 5.4.12 to 5.4.14 (#1003). */
const shot1003 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1003/${name}-${project.name}.png`, animations: "disabled" });

test.describe("relays", () => {
  test("reads both lists with each relay's connection, and Edit opens them (s-m-relays)", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "relays", "unreachable=wss://relay.three.example");
    const nip65 = page.getByTestId("relays-nip65");
    await expect(nip65.getByRole("heading")).toHaveText("Profile relays");
    await expect(page.getByTestId("relays-inbox").getByRole("heading")).toHaveText("Inbox relays");
    await expect(nip65.getByTestId("relay-row")).toHaveText([
      "relay.one.exampleConnected",
      "relay.two.exampleConnected",
      "relay.three.exampleNot reachable",
    ]);
    await expect(page.getByTestId("relays-inbox").getByTestId("relay-connected")).toHaveCount(2);
    await expect(page.getByTestId("remove-relay")).toHaveCount(0);
    await expect(page.getByTestId("relays-unpublished")).toHaveCount(0);
    await expect(page.getByTestId("relays-edit-button")).toBeVisible();
    await fits(page);
    await shot1003(page, "relays", testInfo);

    // A relay that comes back says so at once.
    await page.evaluate(() => window.fake.setRelayStatus("wss://relay.three.example", "connected"));
    await expect(nip65.getByTestId("relay-connected")).toHaveCount(3);

    await page.getByTestId("relays-edit-button").click();
    await expect(page.getByTestId("relays-edit").getByRole("heading", { level: 2 })).toHaveText("Edit relays");
    await expect(page.getByTestId("relays-edit")).toContainText("Keep at least one relay in each list.");
    await expect(nip65.getByTestId("remove-relay")).toHaveCount(3);
    await fits(page);
    await shot1003(page, "relays-edit", testInfo);
    await page.getByTestId("relays-done").click();
    await expect(page.getByTestId("relays")).toBeVisible();
    await expect(page.getByTestId("relays-edit-button")).toBeVisible();
  });

  test("one card when a list is not published, and Publish again (s-m-relays-warning)", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "relays", "unpublished=inbox&unreachable=wss://relay.three.example");
    const card = page.getByTestId("relays-unpublished");
    await expect(card).toContainText("Your inbox relays aren't published");
    await expect(card).toContainText("Until they are, invitations to new chats and groups can't reach you.");
    await expect(page.getByTestId("relays-inbox").getByTestId("relays-none")).toHaveText("None published");
    await fits(page);
    await shot1003(page, "relays-warning", testInfo);

    await page.getByTestId("relays-publish-again").click();
    await expect(toast(page)).toContainText("Relay lists updated");
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("relays-inbox").getByTestId("relay-row")).toHaveCount(2);
    expect((await calls(page, "setAccountInboxRelays")).at(-1)?.[1]).toEqual([
      "wss://relay.one.example",
      "wss://relay.two.example",
    ]);
  });

  test("adding, a refused address, and the last relay, in Edit", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "relays");
    await page.getByTestId("relays-edit-button").click();
    const nip65 = page.getByTestId("relays-nip65");
    await expect(nip65.getByTestId("relay-row")).toHaveCount(3);
    await expect(page.getByTestId("relays-inbox").getByTestId("relay-row")).toHaveCount(2);

    // The sheet adds only an address that is new and could be a relay's.
    await page.getByTestId("add-relay-nip65").click();
    const sheet = page.getByTestId("add-relay-sheet");
    await expect(sheet.getByTestId("relay-url")).toBeFocused();
    await expect(sheet.getByTestId("add-relay")).toBeDisabled();
    await sheet.getByTestId("relay-url").fill("wss://relay.one.example");
    await expect(sheet.getByTestId("add-relay")).toBeDisabled();
    await sheet.getByTestId("relay-url").fill("wss://relay.four.example");
    await fits(page);
    await shot(page, "relays-add", testInfo);
    await sheet.getByTestId("add-relay").click();
    await expect(toast(page)).toContainText("Relay lists updated");
    await expect(nip65.getByTestId("relay-row")).toHaveCount(4);
    expect((await calls(page, "setAccountNip65Relays")).at(-1)?.[1]).toContain("wss://relay.four.example");

    // The back end says it is retired: nothing is published.
    await page.getByTestId("add-relay-inbox").click();
    await page.getByTestId("relay-url").fill("wss://relay.retired.example");
    await page.getByTestId("add-relay").click();
    await expect(toast(page)).toContainText("wss://relay.retired.example is a retired relay.");
    expect(await calls(page, "setAccountInboxRelays")).toEqual([]);

    // The last relay of a list stays.
    const inbox = page.getByTestId("relays-inbox");
    await inbox.getByTestId("remove-relay").first().click();
    await expect(inbox.getByTestId("relay-row")).toHaveCount(1);
    await inbox.getByTestId("remove-relay").click();
    await expect(inbox.getByTestId("keep-one")).toHaveText("Keep at least one relay.");
    await expect(inbox.getByTestId("relay-row")).toHaveCount(1);
    await fits(page);
    await shot(page, "relays-keep-one", testInfo);
  });

  test("loading, and lists that cannot be read", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "relays", "hold=accountRelayLists");
    await expect(page.getByTestId("page-relays").getByRole("status")).toContainText("Loading relays");
    await shot(page, "relays-loading", testInfo);

    await openPage(page, testInfo, "relays", "fail=accountRelayLists:RuntimeBusy");
    await expect(page.getByTestId("page-relays")).toContainText("Couldn't load this screen");
    await expect(page.getByTestId("retry")).toHaveText("Retry");
    await fits(page);
    await shot(page, "relays-failed", testInfo);
  });
});

test.describe("developer tools and key packages", () => {
  test("off, on, and the key packages", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "developer");
    await expect(page.getByTestId("developer-mode")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("open-key-packages")).toHaveCount(0);
    await fits(page);
    await shot(page, "developer-off", testInfo);

    await page.getByTestId("developer-mode").click();
    await expect(page.getByTestId("exporter-summary")).toHaveText(
      "Usage: Unavailable in this build. Diagnostics: Unavailable in this build.",
    );
    await expect(page.getByTestId("relay-health")).toContainText("Connected");
    await fits(page);
    await shot(page, "developer-on", testInfo);

    await page.getByTestId("open-key-packages").click();
    await expect(page.getByTestId("subpage-key-packages").getByRole("heading", { name: "Key packages" })).toBeFocused();
    await expect(page.getByTestId("current-key-package")).toBeVisible();
    await expect(page.getByTestId("history-event")).toHaveCount(1);
    await page.getByTestId("publish-key-package").click();
    await expect(toast(page)).toContainText("New key package published");
    await expect(page.getByTestId("history-event")).toHaveCount(2);
    await expect(page.getByTestId("history-event").first()).toContainText("Current");
    await expect(page.getByTestId("history-event").nth(1)).toContainText("Superseded");
    await fits(page);
    await shot(page, "key-packages", testInfo);

    await page.getByTestId("subpage-back").click();
    await expect(page.getByTestId("developer-mode")).toHaveAttribute("aria-checked", "true");
  });

  test("other key packages on the relays, and deleting one", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "developer", "developer&packages");
    await page.getByTestId("open-key-packages").click();
    const others = page.getByTestId("other-key-package");
    await expect(others).toHaveCount(2);
    await expect(others.first()).toContainText("Retained on this device");
    await expect(others.nth(1)).toContainText("Observed on relays");
    await expect(others.first().getByTestId("delete-key-package")).toHaveAccessibleName(/^Delete key package bbbbbbbb…bbbbbb$/);
    await fits(page);
    await shot(page, "key-packages-others", testInfo);
    await others.first().getByTestId("delete-key-package").click();
    await expect(toast(page)).toContainText("Key package deleted");
    const [deleted] = await calls(page, "deleteAccountKeyPackage");
    expect(deleted?.[1]).toBe("b".repeat(64));
    expect(deleted?.[2]).toEqual(["wss://relay.one.example", "wss://relay.two.example"]);
  });

  test("key packages loading, and failing", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "developer", "developer&hold=localAccountKeyPackages");
    await page.getByTestId("open-key-packages").click();
    await expect(page.getByTestId("key-packages").getByRole("status")).toContainText("Loading key packages");
    await shot(page, "key-packages-loading", testInfo);

    await openPage(page, testInfo, "developer", "developer&fail=localAccountKeyPackages:RuntimeBusy");
    await page.getByTestId("open-key-packages").click();
    await expect(page.getByTestId("key-packages")).toContainText("Couldn't load this screen");
    await fits(page);
    await shot(page, "key-packages-failed", testInfo);
  });
});

test.describe("notifications", () => {
  test("the profile's switch, and the device's preview and mentions", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "notifications");
    await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "true");
    // The choices open under "Show in notifications" (m-notifications, #1054).
    await expect(page.getByTestId("show-in-notifications")).toContainText("Generic");
    await expect(page.getByTestId("preview-mode")).toHaveCount(0);
    await page.getByTestId("show-in-notifications").click();
    // Nothing is revealed until the user asks for more.
    await expect(page.getByTestId("preview-mode").getByRole("radio", { name: "Generic" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(page.getByTestId("preview-example")).toHaveText("New encrypted message");
    await expect(page.getByTestId("mentions-in-muted")).toHaveAttribute("aria-checked", "true");
    await fits(page);
    await shot(page, "notifications", testInfo);

    await page.getByTestId("preview-mode").getByRole("radio", { name: "Name only" }).click();
    await expect(page.getByTestId("preview-example")).toHaveText("Mom sent a message");
    await page.getByTestId("preview-mode").getByRole("radio", { name: "Name only" }).press("ArrowUp");
    await expect(page.getByTestId("preview-example")).toHaveText("Mom: Good morning!");
    await expect(page.getByTestId("show-in-notifications")).toContainText("Name and message");

    // Off for the profile: the device's choices shape nothing, so they rest.
    await page.getByTestId("local-notifications").click();
    await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("preview-mode").getByRole("radio").first()).toBeDisabled();
    await expect(page.getByTestId("mentions-in-muted")).toBeDisabled();
    await fits(page);
    await shot(page, "notifications-off", testInfo);

    // The device's choice is the back end's, in the file the notifications read: not the page's storage.
    expect(await calls(page, "setNotificationPreviewMode")).toEqual([["senderOnly"], ["senderAndMessage"]]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("notifications.")))).toEqual(
      [],
    );
  });

  // #1054 (a): board 1.8.8's words; profile headings only with two or more profiles.
  test("in the board's words, with headings for profiles only when there are two", async ({ page }, testInfo) => {
    const shot1054 = (name: string) =>
      page.screenshot({ path: `evidence/1054/${name}-${testInfo.project.name}.png`, animations: "disabled" });
    const headings = page.getByTestId("notifications").locator(".ui-section-heading");

    await openPage(page, testInfo, "notifications");
    await expect(page.getByTestId("local-notifications")).toHaveAccessibleName("Notify me about messages");
    await expect(page.getByTestId("show-in-notifications")).toContainText("Show in notifications");
    await expect(headings.first()).toHaveText("Messages");
    await expect(headings.filter({ hasText: "All profiles on this device" })).toHaveCount(0);
    await fits(page);
    await shot1054("notifications-one-profile");
    await page.getByTestId("show-in-notifications").click();
    await expect(page.getByTestId("preview-mode")).toBeVisible();
    await fits(page);
    await shot1054("notifications-show-in-open");

    await openPage(page, testInfo, "notifications", "profiles");
    await expect(headings.first()).toHaveText("Current profile");
    await expect(headings.nth(1)).toHaveText("All profiles on this device");
    await expect(headings.filter({ hasText: /^Messages$/ })).toHaveCount(0);
    await fits(page);
    await shot1054("notifications-two-profiles");
  });

  test("a preview mode that could not be saved", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "notifications", "fail=setNotificationPreviewMode:RuntimeBusy");
    await page.getByTestId("show-in-notifications").click();
    await page.getByTestId("preview-mode").getByRole("radio", { name: "Name only" }).click();
    await expect(page.getByTestId("device-notifications-error")).toBeVisible();
    await expect(page.getByTestId("preview-mode").getByRole("radio", { name: "Generic" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await fits(page);
    await page.screenshot({ path: `evidence/939/preview-not-saved-${testInfo.project.name}.png`, animations: "disabled" });
  });

  test("a phone's permission: asked for, refused, and the way to the system's settings", async ({ page }, testInfo) => {
    const evidence = (name: string) =>
      page.screenshot({ path: `evidence/920/${name}-${testInfo.project.name}.png`, animations: "disabled" });
    const permission = page.getByTestId("notification-permission");

    // Nobody was asked: the button asks, and the choices of this device rest until then.
    await openPage(page, testInfo, "notifications", "phone");
    await expect(permission).toHaveAttribute("data-permission", "notDetermined");
    await expect(permission).toContainText("Allow notifications to use these options.");
    await expect(page.getByTestId("mentions-in-muted")).toBeDisabled();
    await fits(page);
    await evidence("notifications-not-asked");
    await page.getByTestId("allow-notifications").click();
    await expect(permission).toHaveCount(0);
    await expect(page.getByTestId("mentions-in-muted")).toBeEnabled();
    expect(await calls(page, "setLocalNotificationsEnabled")).toHaveLength(1);
    await fits(page);
    await evidence("notifications-allowed");

    // Refused: said so, with the system's settings.
    await openPage(page, testInfo, "notifications", "phone&notifications=denied");
    await expect(permission).toHaveAttribute("data-permission", "denied");
    await expect(permission).toContainText("Notifications are off");
    await expect(permission).toContainText("Turn them on in iOS Settings to use these options.");
    await page.getByTestId("local-notifications").click();
    await page.getByTestId("local-notifications").click();
    await expect(page.getByTestId("local-notifications-error")).toContainText(
      "Notifications are disabled in system settings.",
    );
    await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "false");
    await fits(page);
    await evidence("notifications-refused");
    await page.getByTestId("open-notification-settings").click();
    await expect.poll(() => calls(page, "openNotificationSettings")).toHaveLength(1);

    await openPage(page, testInfo, "notifications", "phone=android&notifications=denied");
    await expect(permission).toContainText("Turn them on in Android Settings to use these options.");
    await fits(page);
    await evidence("notifications-refused-android");
  });

  test("loading, and settings that cannot be read", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "notifications", "hold=notificationSettings");
    await expect(page.getByTestId("page-notifications").getByRole("status").first()).toBeVisible();
    await shot(page, "notifications-loading", testInfo);

    await openPage(page, testInfo, "notifications", "fail=notificationSettings:RuntimeBusy");
    await expect(page.getByTestId("page-notifications")).toContainText("Couldn't load notification settings");
    await expect(page.getByTestId("local-notifications")).toBeDisabled();
    await fits(page);
    await shot(page, "notifications-failed", testInfo);
  });
});

test.describe("chats and storage", () => {
  test("auto-download, its levels, and resetting them", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "storage");
    // The levels are behind "Download media automatically" (m-storage, #1055).
    await expect(page.getByTestId("download-media-row")).toContainText("Automatic");
    await expect(page.getByTestId("remote-gifs")).toHaveAttribute("aria-checked", "false");
    await fits(page);
    await shot(page, "storage", testInfo);
    await page.getByTestId("download-media-row").click();
    await expect(page.getByTestId("auto-download-image")).toContainText("Wi-Fi and cellular");
    await expect(page.getByTestId("auto-download-video")).toContainText("Wi-Fi only");
    await expect(page.getByTestId("reset-auto-download")).toHaveCount(0);

    await page.getByTestId("auto-download-video").click();
    const levels = page.getByTestId("auto-download-levels");
    await expect(levels).toContainText(
      "Choose when videos download automatically. “Wi-Fi only” excludes personal hotspots and connections using Low Data Mode.",
    );
    await levels.getByRole("radio", { name: "Never" }).click();
    await expect(levels.getByRole("radio", { name: "Never" })).toHaveAttribute("aria-checked", "true");
    await fits(page);
    await shot(page, "storage-levels", testInfo);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("auto-download-video")).toContainText("Never");
    expect(await calls(page, "setMediaAutoDownload")).toEqual([[expect.any(String), "video", "never"]]);

    await page.getByTestId("reset-auto-download").click();
    await expect(page.getByTestId("auto-download-video")).toContainText("Wi-Fi only");
    await expect(page.getByTestId("reset-auto-download")).toHaveCount(0);

    await page.getByTestId("subpage-back").click();
    await page.getByTestId("remote-gifs").click();
    expect(await page.evaluate(() => localStorage.getItem("media.automaticallyLoadRemoteGIFs"))).toBe("true");
  });

  // whitenoise-ios/whitenoise-ios/Settings/DataAndStorageView.swift (Sent Media, SentMediaQualityView)
  test("the Sent Media Quality: Standard until High is chosen, kept on the device", async ({ page }, testInfo) => {
    const evidence = (name: string) =>
      page.screenshot({ path: `evidence/962/${name}-${testInfo.project.name}.png`, animations: "disabled", fullPage: true });
    await openPage(page, testInfo, "storage");
    const row = page.getByTestId("sent-media-quality");
    await expect(page.getByTestId("sent-media")).toContainText("Set the quality of photos and voice notes you send.");
    await expect(row).toContainText("Sent media quality");
    await expect(row).toContainText("Standard");
    await row.scrollIntoViewIfNeeded();
    await fits(page);
    await evidence("storage-sent-media");

    await row.click();
    const choices = page.getByTestId("sent-media-qualities");
    await expect(choices.getByRole("radio", { name: /Standard/ })).toHaveAttribute("aria-checked", "true");
    await expect(choices).toContainText("Smaller files, less data");
    await expect(choices).toContainText("Higher quality, larger files");
    await expect(choices).toContainText(
      "Identifying photo metadata, including location, is removed at both quality levels. Videos are sent unchanged.",
    );
    await choices.getByRole("radio", { name: /High/ }).click();
    // Saved at once, and the list stays open with the tick on the choice.
    await expect(choices.getByRole("radio", { name: /High/ })).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("media.sendQuality"))).toBe("high");
    await fits(page);
    await evidence("sent-media-quality");
    await page.keyboard.press("Escape");
    await expect(row).toContainText("High");

    await page.reload();
    await openPage(page, testInfo, "storage");
    await expect(page.getByTestId("sent-media-quality")).toContainText("High");
  });

  test("manage storage: figures, chats, a chat, the largest, removing", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "storage", "storage");
    await page.getByTestId("manage-storage-row").click();
    const manage = page.getByTestId("manage-storage");
    await expect(manage.getByTestId("usage-attachments")).toContainText("4 attachments");
    await expect(manage.getByTestId("usage-unused")).toContainText("Unused database space");
    await expect(manage.getByTestId("storage-chat")).toHaveCount(2);
    await expect(manage.getByTestId("storage-chat").first()).toContainText("Weekend trip");
    await fits(page);
    await shot(page, "manage-storage", testInfo);

    // A shorter time asks first, and says what it removed.
    await manage.getByTestId("keep-media").getByRole("radio", { name: "30 days" }).click();
    const keep = page.getByTestId("keep-confirm");
    await expect(keep).toContainText("Keep media for 30 days?");
    await fits(page);
    await shot(page, "manage-storage-keep", testInfo);
    await keep.getByTestId("confirm").click();
    await expect(toast(page)).toContainText("Removed 2 attachments");
    await expect(manage.getByTestId("storage-chat")).toHaveCount(2);

    // Longer again: no question, and nothing to say.
    await manage.getByTestId("keep-media").getByRole("radio", { name: "Forever" }).click();
    await expect(page.getByTestId("keep-confirm")).toHaveCount(0);
    await expect(manage.getByTestId("keep-media").getByRole("radio", { name: "Forever" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await manage.getByTestId("largest-attachments").click();
    await expect(page.getByTestId("attachment-row")).toHaveCount(2);
    await expect(page.getByTestId("attachment-row").first()).toContainText("Trailhead.mov");
    await expect(page.getByTestId("attachment-row").first()).toContainText("Weekend trip");
    await fits(page);
    await shot(page, "largest-attachments", testInfo);
    await page.getByTestId("subpage-back").click();

    await manage.getByTestId("storage-chat").first().click();
    const chat = page.getByTestId("chat-storage");
    await expect(page.getByTestId("subpage-chat").getByRole("heading", { name: "Weekend trip" })).toBeVisible();
    await expect(chat.getByTestId("attachment-row")).toHaveCount(1);
    await fits(page);
    await shot(page, "chat-storage", testInfo);
    await chat.getByTestId("remove-all").click();
    await expect(page.getByTestId("remove-all-confirm")).toContainText("Remove all attachments in “Weekend trip”?");
    await page.getByTestId("confirm").click();
    await expect(chat.getByTestId("no-attachments")).toHaveText("No downloaded attachments");
    expect(await calls(page, "removeChatAttachments")).toHaveLength(1);
  });

  test("removing older attachments names the day", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "storage", "storage");
    await page.getByTestId("manage-storage-row").click();
    await page.getByTestId("remove-older").click();
    await page.getByTestId("older-oneMonth").click();
    const confirm = page.getByTestId("remove-older-confirm");
    await expect(confirm).toContainText(
      "Attachments received before February 2, 2026 are removed from this device in every chat.",
    );
    await fits(page);
    await shot(page, "remove-older", testInfo);
    await confirm.getByTestId("confirm").click();
    await expect(page.getByTestId("storage-chat")).toHaveCount(2);
    const [removal] = await calls(page, "removeAttachmentsOlderThan");
    expect(removal?.[1]).toBe(Date.UTC(2026, 1, 2) / 1000);
    expect(removal?.[2]).toBeNull();
  });

  test("an empty profile, a paused move, loading and failing", async ({ page }, testInfo) => {
    await openPage(page, testInfo, "storage");
    await page.getByTestId("manage-storage-row").click();
    await expect(page.getByTestId("no-chats")).toHaveText("No downloaded attachments");
    await expect(page.getByTestId("clear-cache")).toBeDisabled();
    await fits(page);
    await shot(page, "manage-storage-empty", testInfo);

    await openPage(page, testInfo, "storage", "storage&migration=paused");
    await page.getByTestId("manage-storage-row").click();
    await expect(page.getByTestId("migration-notice")).toContainText("Attachment storage update paused");
    await expect(page.getByTestId("migration-notice")).toContainText("Needs 640 MB free");
    await fits(page);
    await shot(page, "manage-storage-paused", testInfo);

    await openPage(page, testInfo, "storage", "hold=attachmentStorageUsage");
    await page.getByTestId("manage-storage-row").click();
    await expect(page.getByTestId("manage-storage").getByRole("status").first()).toBeVisible();
    await shot(page, "manage-storage-loading", testInfo);

    await openPage(page, testInfo, "storage", "fail=attachmentStorageUsage:RuntimeBusy&fail=attachmentStorageByChat:RuntimeBusy");
    await page.getByTestId("manage-storage-row").click();
    await expect(page.getByTestId("manage-storage")).toContainText("Couldn't load storage usage");
    await expect(page.getByTestId("manage-storage")).toContainText("Couldn't load chats");
    await fits(page);
    await shot(page, "manage-storage-failed", testInfo);
  });
});
