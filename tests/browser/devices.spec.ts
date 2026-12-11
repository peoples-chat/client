// SPDX-License-Identifier: AGPL-3.0-only
// Linked devices in the app, at both widths, light and dark: the list and its states, one device, linking from both
// sides, sign-ins, the chat list's banner, the unlinked notice and imported history. The rules are in
// src/features/devices/*.test.ts.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakeLinkCode } from "../../src/backend/fake/devices";

declare global {
  interface Window {
    account: string;
    bo: string;
    neighbours: string;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/246/${name}-${project.name}.png`, animations: "disabled" });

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

const goto = (page: Page, search = "") => page.goto(`/tests/browser/devices/index.html?${search}`);
type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

async function openDevices(page: Page, testInfo: TestInfo, search = "") {
  await goto(page, search);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-devices").click();
  await expect(page.getByTestId("page-devices")).toBeVisible();
}

/** Opens the Advanced page of Linked devices. */
async function openAdvanced(page: Page) {
  await page.getByTestId("open-devices-advanced").click();
  await expect(page.getByTestId("devices-advanced")).toBeVisible();
}

const shot974 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/974/${name}-${project.name}.png`, animations: "disabled" });

/** Changes the account's link snapshot as MDK would, and says so. */
async function setSnapshot(page: Page, change: object, account: "self" | "bo" = "self") {
  await page.evaluate(
    ([next, who]) => {
      const id = who === "bo" ? window.bo : window.account;
      const empty = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
      window.fake.setDevices(id, { snapshot: { ...empty, ...(next as object) } });
    },
    [change, account] as const,
  );
}

const comparingPrompt = (promptId: string) => ({
  promptId,
  slotIdHex: "5".repeat(64),
  requestedAt: 1,
  state: { type: "comparing", code: fakeLinkCode },
});

test.describe("the list", () => {
  test("draws each device as m-devices does: a 44 px round tile, 16/500 name, 13.5 lines", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices&counts");
    const row = page.getByTestId("device-row").first();
    const tile = row.locator(".ui-avatar");
    await expect(tile).toHaveClass(/ui-avatar-neutral/);
    expect(await tile.boundingBox()).toMatchObject({ width: 44, height: 44 });
    await expect(row.locator(".ui-row-label")).toHaveCSS("font-weight", "500");
    await expect(row.locator(".ui-row-label")).toHaveCSS("font-size", "16px");
    await expect(row.locator(".device-detail").first()).toHaveCSS("font-size", "13.5px");
    await fits(page);
    await page.screenshot({ path: `evidence/930/devices-${testInfo.project.name}.png`, animations: "disabled" });
  });

  // #974, board 1.9.1: "Linked devices", one list with linked date and last active, one "Link a new device".
  test("is m-devices: the title, one row per device, one button and an Advanced row", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices&progress");
    const pageDevices = page.getByTestId("page-devices");
    await expect(page.getByRole("heading", { name: "Linked devices", exact: true })).toBeVisible();
    await expect(page.getByTestId("settings-devices")).toContainText("Linked devices");
    const list = page.getByTestId("your-devices");
    await expect(list.getByRole("heading")).toHaveText("Your devices");
    // This device first, then the others.
    await expect(list.locator(".ui-row")).toHaveCount(4);
    await expect(list.locator(".ui-row").first()).toHaveAttribute("data-testid", "this-device");
    await expect(page.getByTestId("this-device")).toContainText("Phone");
    await expect(page.getByTestId("this-device").locator(".device-detail")).toHaveText("Active now");
    const rows = page.getByTestId("device-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("MacBook");
    await expect(rows.nth(0).locator(".device-detail").first()).toHaveText("Linked February 1, active today");
    await expect(rows.nth(0)).toContainText("Adding to chats: 7 of 12");
    // Nobody named it: it reads as what it runs.
    await expect(rows.nth(1)).toContainText("Linux · peoples.chat");
    await expect(rows.nth(1).locator(".device-detail").first()).toHaveText("Linked January 11, active yesterday");
    await expect(rows.nth(2).locator(".device-detail").first()).toHaveText("Linked August 14, 2025, active last month");
    await expect(rows.nth(2)).toContainText("Inactive");
    // One button, as the board's footer; the other way to link, sign-ins and the counts are under Advanced.
    await expect(pageDevices.getByRole("button", { name: "Link a new device" })).toHaveCount(1);
    await expect(page.getByTestId("link-this-device")).toHaveCount(0);
    await expect(page.getByTestId("sign-ins")).toHaveCount(0);
    await expect(page.getByTestId("chat-counts")).toHaveCount(0);
    await expect(page.getByTestId("open-devices-advanced")).toHaveText("Advanced");
    await expect(pageDevices).not.toContainText("Use “Add a new device”");
    await fits(page);
    await shot974(page, "linked-devices", testInfo);

    await page.getByTestId("add-device").click();
    await expect(page.getByTestId("code-link-sheet")).toContainText("Link a new device");
  });

  test("puts earlier sign-ins under Advanced, and no other way to link (#473)", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices&signins&counts");
    await openAdvanced(page);
    const advanced = page.getByTestId("devices-advanced");
    await expect(advanced.getByRole("heading", { name: "Advanced" })).toBeFocused();
    await expect(page.getByTestId("your-devices")).toHaveCount(0);
    // The new sign-in is the card on the page; only the earlier one is listed here.
    await expect(advanced.getByTestId("sign-ins").getByRole("heading")).toHaveText("Earlier sign-ins");
    await expect(advanced.getByTestId("sign-in")).toHaveCount(1);
    await expect(advanced.getByTestId("sign-in")).toContainText("Signed in before this device");
    await expect(advanced.getByTestId("sign-in")).toContainText("last seen 3 days ago · signed out");
    await expect(advanced.getByTestId("check-sign-ins")).toBeVisible();
    // Linked: no fresh start.
    await expect(advanced.getByTestId("start-fresh")).toHaveCount(0);
    // The chat counts went to Sync status (#424).
    await expect(advanced.getByTestId("chat-counts")).toHaveCount(0);
    // Devices link by QR code only (#473): White Noise's Link to another device, by MDK's emoji, is not here.
    await expect(advanced.getByTestId("link-this-device")).toHaveCount(0);
    await expect(advanced).not.toContainText("Link to another device");
    await fits(page);
    await shot974(page, "advanced", testInfo);

    await page.getByTestId("subpage-back").click();
    await expect(page.getByTestId("your-devices")).toBeVisible();
    await expect(page.getByTestId("devices-advanced")).toHaveCount(0);
  });

  test("when this device is not linked, offers a fresh start for earlier sign-ins", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins");
    await expect(page.getByTestId("not-linked")).toContainText("This device isn’t linked to any other devices.");
    // The new sign-in is the card on the page; the earlier one, from before this device, is under Advanced.
    await expect(page.getByTestId("new-sign-in")).toHaveCount(1);
    await openAdvanced(page);
    await expect(page.getByTestId("start-fresh")).toBeVisible();
    await fits(page);
    await shot(page, "not-linked", testInfo);

    await page.getByTestId("start-fresh").click();
    const confirm = page.getByTestId("device-confirm");
    await expect(confirm).toContainText("Start fresh on this device?");
    await expect(confirm).toContainText("You can still link this device to one of them later.");
    await shot(page, "start-fresh-question", testInfo);
    await confirm.getByTestId("confirm").click();
    await expect(page.getByTestId("start-fresh")).toHaveCount(0);
    expect(await calls(page, "startFresh")).toHaveLength(1);
    await page.getByTestId("subpage-back").click();
    await expect(page.getByTestId("started-fresh")).toHaveText(
      "This device started fresh. Only chats you’re invited to from now on appear here.",
    );
  });

  test("with nothing at all says so", async ({ page }, testInfo) => {
    await openDevices(page, testInfo);
    await expect(page.getByTestId("not-linked")).toBeVisible();
    await expect(page.getByTestId("new-sign-in")).toHaveCount(0);
    await fits(page);
    await shot(page, "empty", testInfo);
    await shot974(page, "linked-devices-empty", testInfo);
    await openAdvanced(page);
    await expect(page.getByTestId("no-sign-ins")).toHaveText("No earlier sign-ins.");
  });

  test("loads, and says when it could not", async ({ page }, testInfo) => {
    await goto(page, "hold=linkedDevices&hold=unrecognizedSignIns");
    await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
    await page.getByTestId("settings-devices").click();
    await expect(page.getByTestId("devices").getByTestId("loading-state")).toHaveCount(1);
    await shot(page, "loading", testInfo);
    await openAdvanced(page);
    await expect(page.getByTestId("sign-ins").getByTestId("loading-state")).toHaveCount(1);

    await goto(page, "fail=linkedDevices:RuntimeBusy&fail=unrecognizedSignIns:RuntimeBusy");
    await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
    await page.getByTestId("settings-devices").click();
    await expect(page.getByTestId("devices-failed")).toBeVisible();
    await expect(page.getByTestId("devices-retry")).toHaveText("Try again");
    await fits(page);
    await shot(page, "failed", testInfo);
    await openAdvanced(page);
    await expect(page.getByTestId("sign-ins-failed")).toBeVisible();
  });

  test("warns: someone else has the key, out of sync, key not refreshed", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "compromise&stalled&overdue&moves");
    await expect(page.getByTestId("compromise")).toContainText("Someone else may have your profile key");
    await expect(page.getByTestId("compromise")).toContainText("A sign-in marked as not you, 5 hours ago");
    await expect(page.getByTestId("stalled")).toContainText("This device is out of sync");
    await expect(page.getByTestId("key-package-overdue")).toContainText("Keep peoples.chat open and online");
    await expect(page.getByTestId("move-sibling")).toHaveText(/Old laptop is still in your old device list/);
    await fits(page);
    await shot(page, "warnings", testInfo);

    await page.getByTestId("dismiss-compromise").click();
    await expect(page.getByTestId("compromise")).toHaveCount(0);

    // Reset asks first. White Noise then opens Link to another device, MDK's emoji; devices link by code only (#473).
    await page.getByTestId("reset-repair").click();
    await expect(page.getByTestId("device-confirm")).toContainText("Reset this device’s links?");
    await page.getByTestId("device-confirm").getByTestId("confirm").click();
    await expect.poll(() => calls(page, "resetDeviceGroupForRepair")).toHaveLength(1);
    await expect(page.getByTestId("new-device-link")).toHaveCount(0);
    expect(await calls(page, "startDeviceLink")).toEqual([]);
  });
});

test.describe("one device", () => {
  test("is renamed, set and removed", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices");
    await page.getByTestId("device-row").first().click();
    const sheet = page.getByTestId("device-detail");
    await expect(sheet.getByTestId("device-facts")).toContainText("Linked");
    await expect(sheet.getByTestId("device-facts")).toContainText("February 1, 2026");
    await expect(sheet.getByTestId("device-facts")).toContainText("Linked by");
    await fits(page);
    await shot(page, "device", testInfo);

    // Too long a name cannot be saved.
    await sheet.getByTestId("device-name").fill("x".repeat(65));
    await expect(sheet).toContainText("Enter a shorter device name.");
    await expect(sheet.getByTestId("save-name")).toBeDisabled();
    await sheet.getByTestId("device-name").fill("Work laptop");
    await sheet.getByTestId("save-name").click();
    await expect(page.getByTestId("device-row").first()).toContainText("Work laptop");

    await sheet.getByTestId("setting-bring-history").click();
    await expect(sheet.getByTestId("setting-bring-history")).toHaveAttribute("aria-checked", "false");
    const settings = await calls(page, "updateLinkedDeviceSettings");
    expect(settings.map((call) => call[2])).toEqual([{ bringHistory: false }]);

    await sheet.getByTestId("remove-device").click();
    const confirm = page.getByTestId("remove-confirm");
    await expect(confirm).toContainText("Remove “Work laptop”?");
    await shot(page, "remove-question", testInfo);
    await confirm.getByTestId("confirm").click();
    await expect(page.getByTestId("device-row").first()).toContainText("Removing…");
    await expect(sheet.getByTestId("remove-device")).toHaveCount(0);
  });

  test("this one points to signing out, and an inactive one offers Keep", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices");
    await page.getByTestId("this-device").click();
    await expect(page.getByTestId("sign-out-hint")).toHaveText(
      "To remove this device you’re using, sign out and choose “Remove my chats from this device”.",
    );
    await expect(page.getByTestId("setting-keep-while-inactive")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("device-detail")).toHaveCount(0);

    await page.getByTestId("device-row").nth(2).click();
    await expect(page.getByTestId("inactive-choice")).toContainText("Unless you keep it");
    await shot(page, "inactive-device", testInfo);
    await page.getByTestId("keep-device").click();
    await expect(page.getByTestId("inactive-choice")).toHaveCount(0);
    await expect(page.getByTestId("setting-keep-while-inactive")).toHaveAttribute("aria-checked", "true");
  });

  test("opens by the keyboard", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "devices");
    await page.getByTestId("device-row").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("device-detail")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "MacBook" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("device-row").first()).toBeFocused();
  });
});

test.describe("a request to link, on the device that is signed in", () => {
  // #473: devices link by QR code only. A request of a device that signed in with its key, from outside a link by code,
  // shows no emoji and no way to link it here: a sign-in to review (spike #474 question 1), "To link it, scan its code",
  // with This was not me and Not now side by side.
  test("presents itself as a sign-in to review, and links nothing", async ({ page }, testInfo) => {
    await goto(page, "devices");
    await expect(page.getByTestId("chats")).toBeVisible();
    await setSnapshot(page, { prompts: [comparingPrompt("p1")] });
    const sheet = page.getByTestId("approve-link");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("emoji-code")).toHaveCount(0);
    await expect(sheet.getByTestId("link-device")).toHaveCount(0);
    await expect(sheet).not.toContainText("They match");
    await expect(sheet).toContainText("A device signed in with your profile key");
    await expect(sheet).toContainText("To link it, scan its code.");
    await expect(sheet.getByRole("textbox")).toHaveCount(0);
    await expect(sheet.getByRole("switch")).toHaveCount(0);
    await expect(sheet.getByTestId("mismatch")).toHaveText("This was not me");
    await expect(sheet.getByTestId("not-now")).toHaveText("Not now");
    const notMe = await sheet.getByTestId("mismatch").boundingBox();
    const notNow = await sheet.getByTestId("not-now").boundingBox();
    expect(Math.abs((notMe?.y ?? 0) - (notNow?.y ?? 1))).toBeLessThan(2);
    await fits(page);
    await page.screenshot({ path: `evidence/484/old-outside-request-${testInfo.project.name}.png`, animations: "disabled" });
    await sheet.getByTestId("not-now").click();
    await expect(sheet).toHaveCount(0);
    expect(await calls(page, "linkDevice")).toEqual([]);
  });

  test("that does not match is not linked, and warns", async ({ page }, testInfo) => {
    await goto(page);
    await expect(page.getByTestId("chats")).toBeVisible();
    await setSnapshot(page, { prompts: [comparingPrompt("p1")] });
    await page.getByTestId("approve-link").getByTestId("mismatch").click();
    const alert = page.getByTestId("mismatch-alert");
    await expect(alert).toContainText("Device not linked");
    await expect(alert).toContainText("Review sign-ins in Settings → Linked devices.");
    await shot(page, "approve-mismatch", testInfo);
    await alert.getByTestId("cancel").click();
    await expect(page.getByTestId("approve-link")).toHaveCount(0);
    await expect.poll(() => calls(page, "declineDeviceLink")).toHaveLength(1);
  });

  test("put away stays in the chat list and the list of devices", async ({ page }, testInfo) => {
    await goto(page);
    await expect(page.getByTestId("chats")).toBeVisible();
    await setSnapshot(page, { prompts: [comparingPrompt("p1")] });
    await page.getByTestId("approve-link").getByRole("button", { name: "Close" }).last().click();
    const banner = page.getByTestId("device-banner");
    await expect(banner).toContainText("New sign-in");
    await expect(banner).toContainText("Signed in with your profile key. To link it, scan its code.");
    await fits(page);
    await shot(page, "banner-request", testInfo);
    await banner.getByTestId("device-banner-action").click();
    await expect(page.getByTestId("approve-link")).toBeVisible();
    await page.getByTestId("approve-link").getByTestId("not-now").click();
    await expect(page.getByTestId("approve-link")).toHaveCount(0);
    await expect(page.getByTestId("device-banner")).toHaveCount(0);
  });

  test("of another profile is reviewed there", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "other");
    await expect(page.getByTestId("other-request")).toHaveText(/A device wants to link Work profile\./);
    await shot(page, "other-profile", testInfo);
    await page.getByTestId("review-other").click();
    await expect(page.getByTestId("approve-link")).toBeVisible();
  });
});

test.describe("adding a device", () => {
  test("Link a new device warns first, and a request of a device that signed in with its key waits behind it (#473)", async ({
    page,
  }, testInfo) => {
    await openDevices(page, testInfo, "devices");
    await page.getByTestId("add-device").click();
    const sheet = page.getByTestId("code-link-sheet");
    await expect(sheet.getByTestId("link-warning")).toContainText("Only link a device that is in front of you.");
    await fits(page);
    await setSnapshot(page, { prompts: [comparingPrompt("p1")] });
    // The request is listed, and does not take the place of the link by code.
    await expect(page.getByTestId("link-request")).toHaveCount(1);
    await expect(sheet.getByTestId("link-warning")).toBeVisible();
    await expect(page.getByTestId("approve-link")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.getByTestId("link-request").click();
    await expect(page.getByTestId("approve-link")).toContainText("To link it, scan its code.");
  });

  test("Advanced has no Link to another device, and no flow of MDK's emoji opens anywhere (#473)", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins&devices");
    await openAdvanced(page);
    await expect(page.getByTestId("link-this-device")).toHaveCount(0);
    await expect(page.getByTestId("link-section")).toHaveCount(0);
    await page.getByTestId("sign-in").first().getByTestId("sign-in-actions").click();
    await expect(page.getByRole("menuitem")).not.toContainText(["Link this device…"]);
    await page.keyboard.press("Escape");
    expect(await calls(page, "startDeviceLink")).toEqual([]);
  });
});

test.describe("sign-ins", () => {
  // #974, board 1.9.1: a new sign-in is the card, "Yes, it was me" / "No, it wasn't me". The board draws it in honey;
  // UI spec U15 (#416) makes it the neutral notice, as honey means radio.
  test("a new one is the notice card of m-devices", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins&devices");
    const card = page.getByTestId("new-sign-in");
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAccessibleName("New sign-in on March 2");
    await expect(card).toContainText("A device signed in with your profile key. Was this you?");
    await expect(card).toContainText("peoples.chat on Android");
    await expect(card.getByRole("button")).toHaveText(["Yes, it was me", "No, it wasn’t me"]);
    await expect(card).toHaveCSS("background-color", testInfo.project.name.endsWith("dark") ? "rgb(35, 43, 38)" : "rgb(236, 238, 233)");
    // Above the list, as on the board.
    const cardBox = await card.boundingBox();
    const listBox = await page.getByTestId("your-devices").boundingBox();
    expect((cardBox?.y ?? 0) < (listBox?.y ?? 0)).toBe(true);
    await fits(page);
    await shot974(page, "new-sign-in", testInfo);

    // Yes: devices link by code only (#473), so it puts the card away (MDK's "not now") and opens no way to link it.
    await card.getByTestId("it-was-me").click();
    await expect.poll(async () => (await calls(page, "answerSignIn")).map((call) => call.slice(1))).toEqual([
      ["7".repeat(64), "notNow"],
    ]);
    await expect(page.getByTestId("new-sign-in")).toHaveCount(0);
    await expect(page.getByTestId("add-device-sheet")).toHaveCount(0);
    await expect(page.getByTestId("approve-link")).toHaveCount(0);
  });

  test("No, it wasn't me asks first, rejects it and warns; the device stays", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins&devices");
    await page.getByTestId("new-sign-in").getByTestId("it-was-not-me").click();
    const confirm = page.getByTestId("device-confirm");
    await expect(confirm).toContainText("Mark sign-in as not you?");
    await shot974(page, "not-me-question", testInfo);
    // Cancel leaves it.
    await confirm.getByTestId("cancel").click();
    await expect(page.getByTestId("new-sign-in")).toHaveCount(1);
    expect(await calls(page, "answerSignIn")).toEqual([]);

    await page.getByTestId("new-sign-in").getByTestId("it-was-not-me").click();
    await page.getByTestId("device-confirm").getByTestId("confirm").click();
    await expect.poll(async () => (await calls(page, "answerSignIn")).map((call) => call.slice(1))).toEqual([
      ["7".repeat(64), "reject"],
    ]);
    await expect(page.getByTestId("new-sign-in")).toHaveCount(0);
    await expect(page.getByTestId("compromise")).toBeVisible();
    // Rejecting removes nothing: the devices are as they were.
    await expect(page.getByTestId("device-row")).toHaveCount(3);
    expect(await calls(page, "removeLinkedDevice")).toEqual([]);
  });

  test("earlier ones are answered from their menu under Advanced; This Wasn't Me asks first", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins&devices");
    await openAdvanced(page);
    const first = page.getByTestId("sign-in").first();
    await first.getByTestId("sign-in-actions").click();
    await expect(page.getByRole("menuitem")).toHaveText(["Not now", "This wasn’t me"]);
    await shot(page, "sign-in-menu", testInfo);
    await page.getByRole("menuitem", { name: "Not now" }).click();
    await expect.poll(async () => (await calls(page, "answerSignIn"))[0]?.slice(1)).toEqual(["8".repeat(64), "notNow"]);

    await page.getByTestId("sign-in").first().getByTestId("sign-in-actions").click();
    // Not now was answered: it is no longer offered.
    await expect(page.getByRole("menuitem")).toHaveText(["This wasn’t me"]);
    await page.getByRole("menuitem", { name: "This wasn’t me" }).click();
    const confirm = page.getByTestId("device-confirm");
    await expect(confirm).toContainText("Mark sign-in as not you?");
    await confirm.getByTestId("confirm").click();
    await expect(page.getByTestId("sign-in")).toHaveCount(0);
    await page.getByTestId("subpage-back").click();
    await expect(page.getByTestId("compromise")).toBeVisible();
  });

  test("Check now looks again", async ({ page }, testInfo) => {
    await openDevices(page, testInfo, "signins");
    await openAdvanced(page);
    await page.getByTestId("check-sign-ins").click();
    await expect.poll(() => calls(page, "checkSignIns")).toHaveLength(1);
  });
});

test.describe("the unlinked notice", () => {
  test("comes when another device unlinks this one, and Later leaves the profile", async ({ page }, testInfo) => {
    await goto(page);
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.evaluate(() => window.fake.hearUnlink(window.account));
    const notice = page.getByTestId("unlinked-notice");
    await expect(notice).toContainText("This device was unlinked");
    await expect(notice).toContainText("removed this device from Emil Dahl");
    await fits(page);
    await shot(page, "unlinked", testInfo);
    await notice.getByTestId("cancel").click();
    await expect(notice).toHaveCount(0);
  });

  // #940: the chats go at once, as whitenoise-mac's AccountExit.leaveSignedOutAccount takes them off screen.
  test("leaves the chats for the choice of a profile, and the choice stays after Later", async ({ page }, testInfo) => {
    await goto(page, "other");
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.evaluate(() => window.fake.hearUnlink(window.account));
    const notice = page.getByTestId("unlinked-notice");
    await expect(notice).toContainText("removed this device from Emil Dahl");
    await expect(page.getByTestId("root-profileSelection")).toBeVisible();
    await expect(page.getByTestId("shell")).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: `evidence/940/unlinked-choose-${testInfo.project.name}.png`, animations: "disabled" });
    await notice.getByTestId("cancel").click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("profile-selection")).toContainText("Work profile");
    await expect(page.getByTestId("chats")).toHaveCount(0);
    await page.screenshot({ path: `evidence/940/unlinked-later-${testInfo.project.name}.png`, animations: "disabled" });
  });

  test("leads to the welcome when it was the only profile", async ({ page }, testInfo) => {
    await goto(page);
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.evaluate(() => window.fake.hearUnlink(window.account));
    await expect(page.getByTestId("unlinked-notice")).toBeVisible();
    await expect(page.getByTestId("root-onboarding")).toBeVisible();
    await expect(page.getByTestId("shell")).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: `evidence/940/unlinked-welcome-${testInfo.project.name}.png`, animations: "disabled" });
  });

  test("reminds at the start, and Delete Everything removes the profile", async ({ page }, testInfo) => {
    await goto(page, "unlinked");
    const notice = page.getByTestId("unlinked-notice");
    await expect(notice).toContainText("removed this device from Work profile");
    await shot(page, "unlinked-reminder", testInfo);
    const bo = await page.evaluate(() => window.bo);
    await notice.getByTestId("confirm").click();
    await expect(notice).toHaveCount(0);
    await expect.poll(() => calls(page, "removeAccount")).toEqual([[bo]]);
  });
});

// #945: what the unlinked notice and a new device show, in evidence/945/.
const shot945 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/945/${name}-${project.name}.png`, animations: "disabled" });

test.describe("#945 the unlinked notice's Delete Everything", () => {
  test("says why it did not delete the profile, and the notice comes back", async ({ page }, testInfo) => {
    await goto(page, "unlinked");
    const notice = page.getByTestId("unlinked-notice");
    await expect(notice).toContainText("removed this device from Work profile");
    await page.evaluate(() => window.fake.fail("removeAccount", { code: "RuntimeBusy" }));
    await notice.getByTestId("confirm").click();
    await expect(page.getByText("Couldn’t delete this profile")).toBeVisible();
    await expect(notice).toContainText("removed this device from Work profile");
    await fits(page);
    await shot945(page, "unlinked-failed", testInfo);
    // Tried again, it goes.
    await notice.getByTestId("confirm").click();
    await expect(notice).toHaveCount(0);
    await expect.poll(async () => (await calls(page, "removeAccount")).length).toBe(2);
  });
});

test.describe("#945 a second device", () => {
  // White Noise offers "Signed in on another device?" here, which links by MDK's emoji; devices link by code only (#473).
  // The offer of Link this device, by code, comes only after a setup in this launch (tests/browser/join-link.spec.ts).
  test("is not offered linking by emoji, nor at all when its setup did not finish in this launch", async ({ page }) => {
    await goto(page, "signins");
    await expect(page.getByTestId("chats")).toBeVisible();
    await page.evaluate(() => window.fake.emit("devicesChanged", { accountIdHex: window.account, part: "signIns" }));
    await expect.poll(async () => (await calls(page, "unrecognizedSignIns")).length).toBeGreaterThan(0);
    await expect(page.getByTestId("new-device-offer")).toHaveCount(0);
    await expect(page.getByTestId("join-offer")).toHaveCount(0);
    await expect(page.getByText("Signed in on another device?")).toHaveCount(0);
    await expect(page.getByTestId("new-device-link")).toHaveCount(0);
    expect(await calls(page, "startDeviceLink")).toEqual([]);
  });
});

test.describe("imported history", () => {
  test("says where earlier messages came from, and while more come", async ({ page }, testInfo) => {
    await goto(page, "devices&history");
    await page.getByTestId("chats").getByText("Neighbours", { exact: true }).click();
    await expect(page.getByTestId("receiving-history")).toHaveText("Bringing earlier messages from your other device…");
    await expect(page.getByTestId("imported-divider")).toHaveText("Messages above came from MacBook");
    await fits(page);
    await shot(page, "history", testInfo);
    await page.evaluate(() =>
      window.fake.setDevices(window.account, {
        historyImports: [{ groupIdHex: window.neighbours, state: { type: "receiving", retrying: true } }],
      }),
    );
    await expect(page.getByTestId("receiving-history")).toHaveText(
      "Still trying to bring earlier messages from your other device…",
    );
    // Once it came, the note goes; the rule stays.
    await page.evaluate(() =>
      window.fake.setDevices(window.account, {
        historyImports: [
          { groupIdHex: window.neighbours, state: { type: "imported", deviceSlotIdHex: "2".repeat(64), deviceLabel: "", at: 1 } },
        ],
      }),
    );
    await expect(page.getByTestId("receiving-history")).toHaveCount(0);
    await expect(page.getByTestId("imported-divider")).toBeVisible();
  });
});
