// SPDX-License-Identifier: AGPL-3.0-only
// Sync status (#424, UI spec U35; boards 7.3.4, 7.3.8, 7.9.4 and 7.9.15), at both widths, light and dark: the summary that
// ends a link on the new device, the one row on Linked devices, the page, and the chat list's notice card that opens it.
// The rules are in src/features/devices/syncStatus.test.ts and store.test.ts.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakeLinkedDevice } from "../../src/backend/fake/devices";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/424/${name}-${project.name}.png`, animations: "disabled", fullPage: true });

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

test.use({ timezoneId: "UTC", locale: "en-US" });

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** Nothing sticks out of the screen, or of the sheet or page that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

const goto = (page: Page, search: string) => page.goto(`/tests/browser/devices/index.html?${search}`);

async function openDevices(page: Page, testInfo: TestInfo, search: string, notices = false) {
  await goto(page, search);
  if (notices) await addNotices(page);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-devices").click();
  await expect(page.getByTestId("page-devices")).toBeVisible();
}

/** Changes the account's link snapshot as MDK would, and says so. */
async function setSnapshot(page: Page, change: object) {
  await page.evaluate((next) => {
    const empty = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
    window.fake.setDevices(window.account, { snapshot: { ...empty, ...(next as object) } });
  }, change);
}

const me = "1".repeat(64);

/** "History may be incomplete": one about the account, one about the neighbours' chat, as MDK keeps them. */
async function addNotices(page: Page) {
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.evaluate(() =>
    window.fake.setRecoveryStatus({
      notices: [
        { noticeId: "a".repeat(48), cause: "deliveryLoss", groupIdHex: null, parkedAtMs: null },
        { noticeId: "b".repeat(48), cause: "epochGap", groupIdHex: window.neighbours, parkedAtMs: null },
      ],
    }),
  );
}

declare global {
  interface Window {
    account: string;
    neighbours: string;
    deviceLinks: { linkedByCode(accountIdHex: string): void };
  }
}

test("Linked devices has one Sync status row, which opens the page of what each chat waits for", async ({ page }, testInfo) => {
  const errors = watch(page);
  await openDevices(page, testInfo, "devices&sync&counts&progress&history", true);
  // 7.9.4: one row, with what still waits in a line; the counts are no longer under Advanced.
  const row = page.getByTestId("open-sync-status-page");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Sync status");
  await expect(row).toContainText("2 chats waiting · 3 chats not ready");
  await expect(page.getByTestId("chat-counts")).toHaveCount(0);
  await fits(page);
  await shot(page, "linked-devices", testInfo);

  await row.click();
  const status = page.getByTestId("sync-status");
  await expect(status).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sync status", exact: true })).toBeVisible();
  // The head: MDK's counts, against the three active devices.
  await expect(status.getByTestId("sync-arrived")).toHaveText("1 chat is on all your devices");
  await expect(status.getByTestId("sync-waiting")).toHaveText("2 chats are waiting for a device");
  await expect(status.getByTestId("sync-closed")).toHaveText("3 chats can’t add your other devices.");
  await expect(status.getByTestId("sync-leftover")).toHaveText(
    "1 chat still includes a device you removed. A chat admin can remove it.",
  );
  // A device still being added keeps its count here too.
  await expect(status.getByTestId("sync-adding-device")).toContainText("MacBook");
  await expect(status.getByTestId("sync-adding-device")).toContainText("Adding to chats: 7 of 12");
  // The waiting chats, by name, with how many of the devices are in them: never which, nor why.
  const waiting = status.getByTestId("sync-waiting-chat");
  await expect(waiting).toHaveCount(2);
  await expect(waiting.nth(0)).toContainText("Book club");
  await expect(waiting.nth(0)).toContainText("On 2 of your 3 devices");
  await expect(waiting.nth(1)).toContainText("Neighbours");
  await expect(waiting.nth(1)).toContainText("On 1 of your 3 devices");
  // The closed chats, in White Noise's order: turning on, waiting for updates, then missing relays.
  const closed = status.getByTestId("sync-closed-chat");
  await expect(closed).toHaveCount(3);
  await expect(closed.nth(0)).toContainText("Ana");
  await expect(closed.nth(0)).toContainText("Turning on automatically");
  await expect(closed.nth(1)).toContainText("Ben");
  await expect(closed.nth(1)).toContainText("Waiting for updates");
  await expect(closed.nth(2)).toContainText("Old flat");
  await expect(closed.nth(2)).toContainText("Missing chat servers");
  // History still coming, and every "History may be incomplete", a chat's under its name.
  await expect(status.getByTestId("sync-receiving")).toContainText("Neighbours");
  await expect(status.getByTestId("sync-receiving")).toContainText("Bringing earlier messages");
  await expect(status.getByTestId("history-notice")).toHaveCount(2);
  await expect(status.getByTestId("sync-notices")).toContainText("Neighbours");
  await fits(page);
  await shot(page, "sync-status", testInfo);
  await status.getByTestId("sync-notices").scrollIntoViewIfNeeded();
  await shot(page, "sync-status-end", testInfo);

  // Check now asks the relays, and shows what that brought.
  await status.getByTestId("sync-check").click();
  await expect(status.getByTestId("sync-waiting")).toHaveText("1 chat is waiting for a device");
  await expect(status.getByTestId("sync-waiting-chat")).toHaveCount(1);
  expect(await calls(page, "checkLinkedDeviceChats")).toHaveLength(1);

  // A notice is dismissed here, on its own.
  await status.getByTestId("history-dismiss").first().click();
  await expect(status.getByTestId("history-notice")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("when every chat is on every device, the page says so", async ({ page }, testInfo) => {
  await openDevices(page, testInfo, "devices");
  await page.evaluate(() => {
    const id = "ab".repeat(32);
    window.fake.setDevices(window.account, { chats: [{ groupIdHex: id, devicesHere: 3 }] });
  });
  await expect(page.getByTestId("open-sync-status-page")).toContainText("All chats are on all your devices");
  await page.getByTestId("open-sync-status-page").click();
  await expect(page.getByTestId("sync-all")).toHaveText("All chats are on all your devices");
  await expect(page.getByTestId("sync-waiting-chats")).toHaveCount(0);
  await expect(page.getByTestId("sync-closed-chats")).toHaveCount(0);
  await fits(page);
  await shot(page, "sync-status-all", testInfo);
});

test("on a device that is not linked, the page says only that", async ({ page }, testInfo) => {
  await openDevices(page, testInfo, "");
  await page.getByTestId("open-sync-status-page").click();
  await expect(page.getByTestId("sync-not-linked")).toContainText("This device isn’t linked to any other devices.");
  await expect(page.getByTestId("sync-check")).toHaveCount(0);
  await shot(page, "sync-status-not-linked", testInfo);
});

test("the chat list's notice card opens Sync status", async ({ page }, testInfo) => {
  await goto(page, "devices&sync");
  await addNotices(page);
  const card = page.getByTestId("history-notice");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("history-open")).toContainText("History may be incomplete");
  await shot(page, "chat-list-card", testInfo);
  await card.getByTestId("history-open").click();
  await expect(page.getByTestId("sync-status")).toBeVisible();
  await expect(page.getByTestId("sync-notices").getByTestId("history-notice")).toHaveCount(2);
});

test("a link by code ends in Bringing your chats over, then What came over", async ({ page }, testInfo) => {
  const errors = watch(page);
  await goto(page, "devices&bringing");
  await expect(page.getByTestId("chats")).toBeVisible();
  // As LinkThisDevice does when its link opens the chats.
  await page.evaluate(() => window.deviceLinks.linkedByCode(window.account));
  const sheet = page.getByTestId("link-summary-sheet");
  const summary = sheet.getByTestId("link-summary");
  // 7.3.4: the count while chats still come.
  await expect(summary).toHaveAttribute("data-summary", "bringing");
  await expect(summary).toContainText("Bringing your chats over");
  await expect(summary.getByTestId("link-summary-count")).toHaveText("7 of 12 chats");
  await expect(summary.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "7");
  await expect(summary.getByTestId("link-summary-closed")).toHaveText("2 chats aren’t ready for linked devices yet");
  await fits(page);
  await shot(page, "bringing-chats", testInfo);

  // 7.3.8: none remain.
  await setSnapshot(page, { chatProgress: [{ slotIdHex: me, onNewDevice: true, total: 12, remaining: 0, closed: 2 }] });
  await expect(summary).toHaveAttribute("data-summary", "cameOver");
  await expect(summary).toContainText("What came over");
  await expect(summary.getByTestId("link-summary-came")).toHaveText("12 chats came over");
  await expect(summary.getByTestId("link-summary-closed")).toHaveText("2 chats aren’t ready for linked devices yet");
  await expect(summary).toContainText("Sync status on your other device says what each chat is waiting for.");
  await fits(page);
  await shot(page, "what-came-over", testInfo);

  // Sync status closes the summary and opens the page.
  await sheet.getByTestId("open-sync-status").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("sync-status")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Link to another device ends in the same summary", async ({ page }, testInfo) => {
  await openDevices(page, testInfo, "");
  await page.getByTestId("open-devices-advanced").click();
  await page.getByTestId("link-this-device").click();
  const sheet = page.getByTestId("new-device-link");
  await sheet.getByTestId("start-linking").click();
  await page.evaluate(
    (devices) => window.fake.setDevices(window.account, { linkedDevices: devices }),
    [
      fakeLinkedDevice(me, { isThisDevice: true, label: "New device" }),
      fakeLinkedDevice("2".repeat(64), { label: "MacBook", platform: "macOS" }),
    ],
  );
  await setSnapshot(page, {
    newDevice: { type: "linked" },
    chatProgress: [{ slotIdHex: me, onNewDevice: true, total: 4, remaining: 1, closed: 0 }],
  });
  await expect(sheet.getByTestId("link-summary")).toHaveAttribute("data-summary", "bringing");
  await expect(sheet.getByTestId("link-summary-count")).toHaveText("3 of 4 chats");
  await setSnapshot(page, {
    newDevice: { type: "linked" },
    chatProgress: [{ slotIdHex: me, onNewDevice: true, total: 4, remaining: 0, closed: 0 }],
  });
  await expect(sheet.getByTestId("link-summary-came")).toHaveText("4 chats came over");
  await expect(sheet.getByTestId("link-summary-closed")).toHaveCount(0);
  await expect(sheet.getByTestId("open-sync-status")).toBeVisible();
  await fits(page);
});
