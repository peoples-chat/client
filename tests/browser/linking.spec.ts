// SPDX-License-Identifier: AGPL-3.0-only
// The linking screens of #1019 (docs/device-linking-protocol.md, flows A and B, worded as section 9): I have my other device here
// on the new device (boards 1.1.2, 1.1.4, 2.1.10) and Link a new device on the old one (board 1.9.2), at both widths, light
// and dark. On a phone the browser's camera sees a film of the other device's code (tests/browser/lock/camera.ts).
import { chromium, expect, type Page, test as base, type TestInfo } from "@playwright/test";
import { systemChrome } from "../../playwright.config";
import type { CodeLinkState } from "../../src/backend/backend";
import type { FakeBackend } from "../../src/backend/fake";
import type { fakeLinkTiming } from "../../src/backend/fake/areas/linking";
import { fakeCheckEmoji, fakeSourceCode, fakeTargetCode } from "../../src/backend/fake/areas/linking";
import { film } from "./lock/camera";
import { toSettings } from "./shell/toSettings";

declare global {
  interface Window {
    linkTiming: typeof fakeLinkTiming;
  }
}

type WithFake = { fake: FakeBackend };

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1019/${name}-${project.name}.png`, animations: "disabled" });

/** The new device: Welcome back of the app, a phone on the phone's width. */
const newDevice = (testInfo: TestInfo) => `/tests/browser/onboarding/setup.html?link${isDesktop(testInfo) ? "" : "&phone=ios"}`;
/** The old device: Ava's chats, on a phone at the phone's width. */
const oldDevice = (testInfo: TestInfo) => `/tests/browser/devices/index.html?devices${isDesktop(testInfo) ? "" : "&phone"}`;

/** A page of a browser whose camera sees that code. */
const test = base.extend<{ sees: (code: string) => Promise<Page> }>({
  sees: async ({ baseURL, viewport, colorScheme }, use, testInfo) => {
    const browsers: Awaited<ReturnType<typeof chromium.launch>>[] = [];
    await use(async (code) => {
      const path = film(`${testInfo.project.name}-${testInfo.testId}`, code);
      const browser = await chromium.launch({
        channel: systemChrome ? "chrome" : undefined,
        args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${path}`],
      });
      browsers.push(browser);
      const context = await browser.newContext({ baseURL, viewport, colorScheme, reducedMotion: "reduce", permissions: ["camera"] });
      return context.newPage();
    });
    for (const browser of browsers) await browser.close();
  },
});

base.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .link-new-main")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

/** The other device takes its time: the screen stays as it is until a test says what happens. */
const holdOtherDevice = (page: Page) =>
  page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 600_000, approveAfter: 600_000 }));
const say = (page: Page, state: CodeLinkState) =>
  page.evaluate((next) => (window as unknown as WithFake).fake.emit("codeLinkChanged", { state: next }), state);

/** Welcome back, the chooser of a phone: a computer's first screen is the code itself (#413). */
async function openChooser(page: Page, testInfo: TestInfo) {
  await page.goto(newDevice(testInfo));
  await holdOtherDevice(page);
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("welcome-back")).toBeVisible();
}

/** The new device's code: on a computer Welcome → I already have a profile (#413), on a phone Welcome back → I have my other device here. */
async function openLink(page: Page, testInfo: TestInfo) {
  if (isDesktop(testInfo)) {
    await page.goto(newDevice(testInfo));
    await holdOtherDevice(page);
    await page.getByTestId("sign-in").click();
    return page.getByTestId("link-welcome");
  }
  await openChooser(page, testInfo);
  await page.getByTestId("way-link").click();
  return page.getByTestId("link-this-device");
}

async function openLinkNewDevice(page: Page, testInfo: TestInfo) {
  await page.goto(oldDevice(testInfo));
  await holdOtherDevice(page);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-devices").click();
  await page.getByTestId("add-device").click();
  const sheet = page.getByTestId("code-link-sheet");
  await expect(sheet.getByTestId("link-warning")).toBeVisible();
  return sheet;
}

test.describe("the new device: I have my other device here", () => {
  test("Welcome back offers it first, worded for the code", async ({ page }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer goes straight to the code (#413)");
    await openChooser(page, testInfo);
    await expect(page.getByTestId("way-link")).toContainText("One device shows a code and the other scans it.");
    await expect(page.locator("button.way-in")).toHaveCount(2);
    await fits(page);
    await shot(page, "1-welcome-back", testInfo);
  });

  test("shows its code (flow A), with the scan on a phone and the key on a computer", async ({ page }, testInfo) => {
    const screen = await openLink(page, testInfo);
    await expect(screen.getByRole("heading", { level: 1 })).toHaveText(isDesktop(testInfo) ? "peoples.chat" : "Link this phone");
    await expect(screen.getByTestId("link-code")).toBeVisible();
    await expect(screen).toContainText("Scan this with your other device.");
    await expect(screen).toContainText("On your other device, open Settings → Linked devices → Link a new device.");
    const code = await screen.getByTestId("link-code").boundingBox();
    expect(code?.width).toBeLessThanOrEqual(260);
    if (isDesktop(testInfo)) {
      await expect(screen.getByTestId("sign-in")).toHaveText("Use my profile key");
      await expect(screen.getByTestId("link-scan-instead")).toHaveCount(0);
      // The card of d-link: the code beside the text.
      const text = await screen.locator(".link-new-text").boundingBox();
      expect((code?.x ?? 0) > (text?.x ?? 0) + (text?.width ?? 0) - 1).toBe(true);
    } else {
      await expect(screen.getByTestId("link-scan-instead")).toHaveText("Scan its code instead");
      await expect(screen.getByTestId("link-import-key")).toHaveCount(0);
    }
    const instead = screen.getByTestId(isDesktop(testInfo) ? "sign-in" : "link-scan-instead");
    expect((await instead.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await fits(page);
    await shot(page, "2-new-device-code", testInfo);
  });

  test("a computer without a camera imports the key instead", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "A phone scans");
    const screen = await openLink(page, testInfo);
    await expect(screen.getByTestId("link-code")).toBeVisible();
    await screen.getByTestId("sign-in").click();
    await expect(page.getByTestId("sign-in-screen")).toBeVisible();
    await expect(page.getByTestId("key-file")).toHaveText("Open a file");
    expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("cancelCodeLink").length)).toBe(1);
  });

  test("scans the old device's code (flow B) and shows the three pictures", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no scan");
    const page = await sees(fakeSourceCode);
    const screen = await openLink(page, testInfo);
    await page.getByTestId("link-scan-instead").click();
    await expect(screen.getByTestId("check-emoji")).toBeVisible();
    await expect(screen).toContainText("Tap these on your other device.");
    await expect(screen.getByTestId("check-emoji").getByRole("listitem")).toHaveText(
      fakeCheckEmoji.map(({ emoji, description }) => `${emoji}${description}`),
    );
    const calls = await page.evaluate(() => (window as unknown as WithFake).fake.calls("scanSourceLinkCode"));
    expect(calls).toEqual([[fakeSourceCode, "iPhone", "iOS"]]);
    await fits(page);
    await shot(page, "3-new-device-emoji", testInfo);
  });

  test("a code of another new device says which screen to open", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no scan");
    const page = await sees(fakeTargetCode);
    await openLink(page, testInfo);
    await page.getByTestId("link-scan-instead").click();
    await expect(page.getByTestId("link-ended-sameRole")).toContainText("That code is from another new device.");
    await fits(page);
    await shot(page, "4-new-device-wrong-code", testInfo);
  });

  test("asks Sign in as …? before anything is stored, and opens the chats once linked", async ({ page }, testInfo) => {
    if (isDesktop(testInfo)) {
      // The first code went out before the test could ask for a scan: a new one, by way of the sign-up and back.
      await expect((await openLink(page, testInfo)).getByTestId("link-code")).toBeVisible();
      await page.evaluate(() => Object.assign(window.linkTiming, { scanNewDeviceAfter: 50, approveAfter: 50 }));
      await page.getByTestId("create-account").click();
      await page.getByTestId("onboarding-back").click();
      await page.getByTestId("welcome").getByTestId("sign-in").click();
    } else {
      await openChooser(page, testInfo);
      await page.evaluate(() => Object.assign(window.linkTiming, { scanNewDeviceAfter: 50, approveAfter: 50 }));
      await page.getByTestId("way-link").click();
    }
    const confirm = page.getByTestId("link-confirm");
    await expect(confirm).toContainText("Sign in as Anna?");
    await expect(confirm.getByRole("button")).toHaveText(["Yes, that’s me", "No, stop"]);
    await fits(page);
    await shot(page, "5-new-device-sign-in-as", testInfo);
    await confirm.getByTestId("link-confirm-yes").click();
    await expect(page.getByTestId("link-linked")).toHaveText("You’re in.Your chats are on their way.");
    await fits(page);
    await shot(page, "6-new-device-linked", testInfo);
  });

  test("says that it took too long, and that nothing was shared", async ({ page }, testInfo) => {
    await openLink(page, testInfo);
    await expect(page.getByTestId("link-code")).toBeVisible();
    await say(page, { type: "ended", reason: "timedOut" });
    await expect(page.getByTestId("link-ended-timedOut")).toContainText("That took too long.Nothing was shared.");
    await fits(page);
    await shot(page, "7-new-device-timed-out", testInfo);
  });
});

test.describe("the old device: Link a new device", () => {
  test("warns first: only a device in front of you", async ({ page }, testInfo) => {
    await openLinkNewDevice(page, testInfo);
    await fits(page);
    await shot(page, "8-old-device-warning", testInfo);
  });

  test("a phone scans the new device's code (flow A) and asks to approve", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no scan");
    const page = await sees(fakeTargetCode);
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    await expect(sheet).toContainText("Link this device to Emil Dahl’s profile?");
    await expect(sheet).toContainText("It will be able to read and send your messages as you. Only continue if you are holding it.");
    await expect(sheet.getByTestId("link-device")).toHaveText("Anna's phoneiOS");
    await fits(page);
    await shot(page, "9-old-device-approve", testInfo);
  });

  test("a phone's camera, which tells another code apart, with a code to show instead", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no scan");
    const page = await sees("https://example.com/menu");
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    await expect(sheet).toContainText("Point at the code on your new device.");
    await expect(sheet.getByTestId("scanner-hint")).toHaveText("This is not a code for linking a device.");
    expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("scanLinkCode").length)).toBe(0);
    await expect(sheet.getByTestId("link-show-instead")).toHaveText("Show a code instead");
    await fits(page);
    await shot(page, "10-old-device-scanner", testInfo);
  });

  test("shows its code (flow B), kept to itself", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    if (!isDesktop(testInfo)) await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    await expect(sheet).toContainText("Keep this code to yourself. Don’t send it to anyone and don’t show it on a call.");
    if (isDesktop(testInfo)) await expect(sheet.getByTestId("link-scan-instead")).toHaveCount(0);
    else await expect(sheet.getByTestId("link-scan-instead")).toHaveText("Scan a code instead");
    await fits(page);
    await shot(page, "11-old-device-code", testInfo);
  });

  test("shows the rows and None of these once its code was scanned, and links with the right row", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    // The fake's new device scans the code at once.
    await page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 10 }));
    await sheet.getByTestId("link-continue").click();
    if (!isDesktop(testInfo)) await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-rows").getByRole("button")).toHaveCount(3, { timeout: 5000 });
    await expect(sheet).toContainText("Link “Anna's laptop”?");
    await expect(sheet).toContainText("Your new device shows three pictures. Tap the same row here.");
    await expect(sheet.getByTestId("link-none")).toHaveText("None of these");
    for (const row of await sheet.getByTestId("link-rows").getByRole("button").all()) {
      expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await fits(page);
    await shot(page, "12-old-device-rows", testInfo);
    await sheet.getByTestId("link-row-1").click();
    await expect(sheet.getByTestId("link-linked")).toHaveText("Linked.You can remove it at any time in Settings → Linked devices.");
    await fits(page);
    await shot(page, "13-old-device-linked", testInfo);
  });

  test("a wrong row stops, and says to cancel on the new device too", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    if (!isDesktop(testInfo)) await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    await say(page, {
      type: "pickRow",
      deviceName: "Anna's laptop",
      platform: "macOS",
      accountIdHex: "",
      rows: [fakeCheckEmoji, fakeCheckEmoji, fakeCheckEmoji],
      join: false,
    });
    await say(page, { type: "ended", reason: "notMatched" });
    await expect(sheet.getByTestId("link-ended-notMatched")).toContainText(
      "You didn’t tap the row your new device shows, so nothing was shared. Tap Cancel on your new device too.",
    );
    await fits(page);
    await shot(page, "14-old-device-not-matched", testInfo);
  });

  test("tells no network apart from relays that would not carry the link (#463)", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    if (!isDesktop(testInfo)) await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    const evidence = (name: string) =>
      page.screenshot({ path: `evidence/463/${name}-${testInfo.project.name}.png`, animations: "disabled" });
    await say(page, { type: "ended", reason: "unreachable" });
    await expect(sheet.getByTestId("link-ended-unreachable")).toContainText("Couldn’t reach the network.Nothing was shared.");
    await fits(page);
    await evidence("1-no-network");
    await say(page, { type: "ended", reason: "relaysRefused" });
    const refused = sheet.getByTestId("link-ended-relaysRefused");
    await expect(refused).toContainText("The link couldn’t get through.");
    await expect(refused).toContainText(
      "You’re online, but the services that pass the link between your devices turned it away. Nothing was shared. Try again later.",
    );
    await expect(sheet.getByTestId("link-ended-unreachable")).toHaveCount(0);
    await fits(page);
    await evidence("2-relays-refused");
  });
});

/**
 * #473, Brian's decision of 10 December 2026: devices link by QR code only, in both directions, and direction B keeps the
 * pick-a-row step. Each entry point offers both directions where there is a camera (a phone), and only showing where there
 * is none (a computer). No emoji comparison and no typed code anywhere.
 */
test.describe("QR code only, in both directions (#473)", () => {
  const evidence = (page: Page, name: string, { project }: TestInfo) =>
    page.screenshot({ path: `evidence/473/${name}-${project.name}.png`, animations: "disabled" });

  /** Nothing on the page links by comparing emoji or by a typed code. */
  async function noOtherWay(page: Page) {
    for (const id of ["they-match", "they-dont-match", "emoji-code", "new-device-offer", "new-device-link", "add-device-sheet"]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }
    await expect(page.getByText(/They match|Compare emoji|Type the number|Use a number/)).toHaveCount(0);
    await expect(page.locator("input[inputmode=numeric]")).toHaveCount(0);
  }

  test("I have my other device here: a phone offers both directions, back and forth", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no camera: see the next test");
    const page = await sees(fakeSourceCode);
    const screen = await openLink(page, testInfo);
    // Direction A: this device shows its code.
    await expect(screen.getByTestId("link-code")).toBeVisible();
    await expect(screen.getByTestId("link-scan-instead")).toHaveText("Scan its code instead");
    await noOtherWay(page);
    await evidence(page, "new-A-1-shows-code", testInfo);
    // Direction B: it scans the old device's code, and shows the three pictures.
    await screen.getByTestId("link-scan-instead").click();
    await expect(screen.getByTestId("check-emoji")).toBeVisible();
    await expect(screen).toContainText("Tap these on your other device.");
    await noOtherWay(page);
    await evidence(page, "new-B-2-pictures", testInfo);
    await fits(page);
  });

  test("I have my other device here: the camera has Show a code instead, back to direction A", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no camera");
    // A film the scanner reads as no code at all keeps the camera on the screen.
    const page = await sees("https://example.com/menu");
    const screen = await openLink(page, testInfo);
    await screen.getByTestId("link-scan-instead").click();
    await expect(screen).toContainText("Point at the code on your other device.");
    await expect(screen.getByTestId("link-show-instead")).toHaveText("Show a code instead");
    await expect(screen.getByTestId("scanner-hint")).toHaveText("This is not a code for linking a device.");
    await noOtherWay(page);
    await evidence(page, "new-B-1-camera", testInfo);
    await screen.getByTestId("link-show-instead").click();
    await expect(screen.getByTestId("link-code")).toBeVisible();
    const calls = await page.evaluate(() => (window as unknown as WithFake).fake.calls("showLinkCode").length);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  test("I have my other device here: a computer without a camera only shows its code", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "A phone has a camera");
    const screen = await openLink(page, testInfo);
    await expect(screen.getByTestId("link-code")).toBeVisible();
    await expect(page.getByTestId("link-scan-instead")).toHaveCount(0);
    await expect(page.getByTestId("link-show-instead")).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);
    await noOtherWay(page);
    await evidence(page, "new-A-1-shows-code", testInfo);
    // After an end, still only showing: Try again shows a new code.
    await say(page, { type: "ended", reason: "timedOut" });
    await expect(page.getByTestId("link-retry")).toBeVisible();
    await expect(page.getByTestId("link-scan-instead")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("scanSourceLinkCode").length)).toBe(0);
  });

  test("Link a new device: a phone offers both directions, back and forth", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no camera: see the next test");
    const page = await sees("https://example.com/menu");
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    // Direction A: the camera, for the new device's code.
    await expect(sheet).toContainText("Point at the code on your new device.");
    await expect(sheet.getByTestId("link-show-instead")).toHaveText("Show a code instead");
    await expect(sheet.getByTestId("scanner-hint")).toHaveText("This is not a code for linking a device.");
    await noOtherWay(page);
    await evidence(page, "old-A-1-camera", testInfo);
    // Direction B: this device shows its code, with the camera a tap away.
    await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    await expect(sheet.getByTestId("link-scan-instead")).toHaveText("Scan a code instead");
    await noOtherWay(page);
    await evidence(page, "old-B-1-shows-code", testInfo);
    await sheet.getByTestId("link-scan-instead").click();
    await expect(sheet).toContainText("Point at the code on your new device.");
    await fits(page);
  });

  test("Link a new device: a computer without a camera only shows its code", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "A phone has a camera");
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    await expect(sheet.getByTestId("link-scan-instead")).toHaveCount(0);
    await expect(sheet.getByTestId("link-show-instead")).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);
    await noOtherWay(page);
    await evidence(page, "old-B-1-shows-code", testInfo);
    await say(page, { type: "ended", reason: "relaysRefused" });
    await expect(sheet.getByTestId("link-retry")).toBeVisible();
    await expect(sheet.getByTestId("link-scan-instead")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("scanLinkCode").length)).toBe(0);
  });

  test("direction A on the old device: the approval, then Linked", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    // The scan itself is the camera's (the tests above); here the approval that follows it, at both widths.
    await say(page, { type: "approve", deviceName: "Anna's phone", platform: "iOS", accountIdHex: "", join: false });
    await expect(sheet.getByTestId("link-approve")).toHaveText("Link");
    await noOtherWay(page);
    await fits(page);
    await evidence(page, "old-A-2-approve", testInfo);
    await say(page, { type: "linked", accountIdHex: "" });
    await expect(sheet.getByTestId("link-linked")).toBeVisible();
    await evidence(page, "old-A-3-linked", testInfo);
  });

  test("direction B on the old device: the rows and None of these, and a wrong row stops it", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 10 }));
    await sheet.getByTestId("link-continue").click();
    if (!isDesktop(testInfo)) await sheet.getByTestId("link-show-instead").click();
    await expect(sheet.getByTestId("link-rows").getByRole("button")).toHaveCount(3, { timeout: 5000 });
    await expect(sheet.getByTestId("link-none")).toHaveText("None of these");
    await noOtherWay(page);
    await evidence(page, "old-B-2-rows", testInfo);
    await say(page, { type: "ended", reason: "notMatched" });
    await expect(sheet.getByTestId("link-ended-notMatched")).toContainText("You didn’t tap the row your new device shows");
    await fits(page);
    await evidence(page, "old-B-3-wrong-row", testInfo);
  });

  test("direction A on the new device: Sign in as …?, then You're in", async ({ page }, testInfo) => {
    if (isDesktop(testInfo)) {
      await expect((await openLink(page, testInfo)).getByTestId("link-code")).toBeVisible();
      await page.evaluate(() => Object.assign(window.linkTiming, { scanNewDeviceAfter: 50, approveAfter: 50 }));
      await page.getByTestId("create-account").click();
      await page.getByTestId("onboarding-back").click();
      await page.getByTestId("welcome").getByTestId("sign-in").click();
    } else {
      await openChooser(page, testInfo);
      await page.evaluate(() => Object.assign(window.linkTiming, { scanNewDeviceAfter: 50, approveAfter: 50 }));
      await page.getByTestId("way-link").click();
    }
    await expect(page.getByTestId("link-confirm")).toBeVisible();
    await noOtherWay(page);
    await evidence(page, "new-A-2-sign-in-as", testInfo);
    await page.getByTestId("link-confirm-yes").click();
    await expect(page.getByTestId("link-linked")).toBeVisible();
    await evidence(page, "new-A-3-linked", testInfo);
  });

  test("the devices could not check MDK's emoji with each other: not linked, and no comparison on either device", async ({ page }, testInfo) => {
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    await say(page, { type: "linking", accountIdHex: "" });
    await say(page, { type: "ended", reason: "notVerified" });
    await expect(sheet.getByTestId("link-ended-notVerified")).toContainText(
      "The devices couldn’t verify each other, so they weren’t linked.",
    );
    await noOtherWay(page);
    await fits(page);
    await evidence(page, "old-not-linked", testInfo);
  });

  test("the expiry, the relays and the wrong row are named, in Danish too", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo) || testInfo.project.name.endsWith("dark"), "One width and theme is enough for the words");
    await page.addInitScript(() => localStorage.setItem("appearance.language", "da"));
    const sheet = await openLinkNewDevice(page, testInfo);
    await sheet.getByTestId("link-continue").click();
    await say(page, { type: "ended", reason: "notMatched" });
    await expect(sheet.getByTestId("link-ended-notMatched")).toContainText("Du trykkede ikke på den række, din nye enhed viser");
    await say(page, { type: "ended", reason: "noAnswer" });
    await expect(sheet.getByTestId("link-ended-noAnswer")).toContainText("så den er måske udløbet");
    await say(page, { type: "ended", reason: "relaysRefused" });
    await expect(sheet.getByTestId("link-ended-relaysRefused")).toContainText("Forbindelsen kom ikke igennem.");
    await evidence(page, "old-da-relays", testInfo);
  });
});

test.describe("the new device: the code names the relays that carry it (#463)", () => {
  test("shows the longer code with its two relays at both widths", async ({ page }, testInfo) => {
    const screen = await openLink(page, testInfo);
    await expect(screen.getByTestId("link-code")).toBeVisible();
    await fits(page);
    await page.screenshot({ path: `evidence/463/3-new-device-code-${testInfo.project.name}.png`, animations: "disabled" });
  });
});
