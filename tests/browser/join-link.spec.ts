// SPDX-License-Identifier: AGPL-3.0-only
// Spike #474, card 3: after a sign-in with the profile key, the device links by code (a join), and a request from outside a
// link by code is a sign-in to review. Both entry points of the new device (Signed in on another device? after its setup,
// and Linked devices while it is not linked) and the outside request, at both widths, light and dark. On a phone the
// browser's camera sees a film of the other device's code (tests/browser/lock/camera.ts).
import { chromium, expect, type Page, test as base, type TestInfo } from "@playwright/test";
import { systemChrome } from "../../playwright.config";
import type { CodeLinkState } from "../../src/backend/backend";
import type { fakeLinkTiming } from "../../src/backend/fake/areas/linking";
import { fakeCheckEmoji, fakeSourceCode } from "../../src/backend/fake/areas/linking";
import { fakeLinkCode } from "../../src/backend/fake/devices";
import { film } from "./lock/camera";
import { toSettings } from "./shell/toSettings";

declare global {
  interface Window {
    account: string;
    linkTiming: typeof fakeLinkTiming;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/484/${name}-${project.name}.png`, animations: "disabled" });

/** The app of a device that signed in with the key, as tests/browser/devices/devices.tsx seeds it; a phone at its width. */
const app = (testInfo: TestInfo, search: string) =>
  `/tests/browser/devices/index.html?${search}${isDesktop(testInfo) ? "" : "&phone"}`;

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

test.use({ timezoneId: "UTC", locale: "en-US" });

base.beforeEach(async ({ page }) => {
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

/** Nothing on the page asks the user to compare MDK's emoji, or to say Yes or No to a match. */
async function noComparison(page: Page) {
  for (const id of ["they-match", "they-dont-match", "emoji-code", "new-device-link"]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await expect(page.getByText(/They match|They don’t match|Compare emoji|Do they match/)).toHaveCount(0);
}

const calls = (page: Page, name: Parameters<Window["fake"]["calls"]>[0]) =>
  page.evaluate((command) => window.fake.calls(command), name);
const say = (page: Page, state: CodeLinkState) =>
  page.evaluate((next) => window.fake.emit("codeLinkChanged", { state: next }), state);
/** The fake's other device takes its time: the screen stays until a test says what happens. */
const holdOtherDevice = (page: Page) =>
  page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 600_000, approveAfter: 600_000, scanNewDeviceAfter: null }));

async function openDevices(page: Page, testInfo: TestInfo) {
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-devices").click();
  await expect(page.getByTestId("page-devices")).toBeVisible();
}

test.describe("entry point 1: the screen after the setup", () => {
  test("is offered once the chats open, and Link this device shows this device's code", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "signins&setup"));
    await holdOtherDevice(page);
    // The screen in place of the chats since #422 (UI spec U34); tests/browser/after-key.spec.ts shows it.
    const offer = page.getByTestId("join-offer");
    await expect(offer).toContainText("Your chats are on your other device");
    await expect(offer.getByTestId("join-offer-link")).toHaveText(isDesktop(testInfo) ? "Link this computer" : "Link this phone");
    await fits(page);
    await offer.getByTestId("join-offer-link").click();
    const sheet = page.getByTestId("join-link-sheet");
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    await expect(sheet.getByRole("heading", { level: 2 }).first()).toHaveText(
      isDesktop(testInfo) ? "Link this computer" : "Link this phone",
    );
    await expect(sheet).toContainText("Scan this with your other device.");
    await expect(sheet).toContainText("On your other device, open Settings → Linked devices → Link a new device.");
    await expect(sheet.getByTestId("link-scan-instead")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
    expect(await calls(page, "showJoinCode")).toHaveLength(1);
    expect(await calls(page, "showLinkCode")).toEqual([]);
    expect(await calls(page, "startDeviceLink")).toEqual([]);
    await noComparison(page);
    await fits(page);
    await shot(page, "2-join-code", testInfo);
  });

  test("links once the other device scanned and approved, then shows what came over", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "signins&setup"));
    await page.evaluate(() => Object.assign(window.linkTiming, { scanNewDeviceAfter: 300, approveAfter: 300 }));
    await page.getByTestId("join-offer").getByTestId("join-offer-link").click();
    const sheet = page.getByTestId("join-link-sheet");
    await expect(sheet.getByTestId("link-linked")).toBeVisible();
    await expect(sheet.getByTestId("link-linked")).toContainText("Linked.");
    await noComparison(page);
    await fits(page);
    await shot(page, "3-join-linked", testInfo);
    await sheet.getByTestId("link-done").click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("link-summary")).toBeVisible();
    expect(await calls(page, "confirmDeviceLinkMatch")).toEqual([]);
  });

  test("put away with I no longer have that device is not offered again", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "signins&setup"));
    const offer = page.getByTestId("join-offer");
    await offer.getByTestId("join-offer-no-device").click();
    await expect(offer).toHaveCount(0);
    await expect(page.getByTestId("chats")).toBeVisible();
    await expect(page.getByTestId("join-link-sheet")).toHaveCount(0);
    expect(await calls(page, "showJoinCode")).toEqual([]);
  });
});

test.describe("entry point 2: Linked devices on a device that is not linked", () => {
  test("offers Link to another device, which shows this device's code", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "signins"));
    await holdOtherDevice(page);
    await openDevices(page, testInfo);
    const notLinked = page.getByTestId("not-linked");
    await expect(notLinked).toContainText("This device isn’t linked to any other devices.");
    await expect(page.getByTestId("link-this-device")).toHaveText("Link to another device");
    await expect(page.getByTestId("page-devices")).toContainText("Use this on a new device, to bring your chats to it from a device that already has them.");
    await fits(page);
    await shot(page, "4-devices-not-linked", testInfo);
    await page.getByTestId("link-this-device").click();
    const sheet = page.getByTestId("join-link-sheet");
    await expect(sheet.getByTestId("link-code")).toBeVisible();
    expect(await calls(page, "showJoinCode")).toHaveLength(1);
    await noComparison(page);
    // An end of a join, in its own words.
    await say(page, { type: "ended", reason: "otherProfile" });
    await expect(sheet.getByTestId("link-ended-otherProfile")).toContainText(
      "The two devices are signed in to different profiles, so nothing was shared.",
    );
    await fits(page);
    await shot(page, "5-join-other-profile", testInfo);
  });

  test("is not offered on a device that is linked", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "devices"));
    await openDevices(page, testInfo);
    await expect(page.getByTestId("your-devices")).toBeVisible();
    await expect(page.getByTestId("link-this-device")).toHaveCount(0);
  });

  test("on a phone, scans the other device's code and shows the three pictures", async ({ sees }, testInfo) => {
    test.skip(isDesktop(testInfo), "A computer has no camera");
    const page = await sees(fakeSourceCode);
    await page.goto(app(testInfo, "signins"));
    await holdOtherDevice(page);
    await openDevices(page, testInfo);
    await page.getByTestId("link-this-device").click();
    const sheet = page.getByTestId("join-link-sheet");
    await sheet.getByTestId("link-scan-instead").click();
    await expect(sheet.getByTestId("check-emoji")).toBeVisible();
    await expect(sheet).toContainText("Tap these on your other device.");
    await expect(sheet.getByTestId("check-emoji").getByRole("listitem")).toHaveText(
      fakeCheckEmoji.map(({ emoji, description }) => `${emoji}${description}`),
    );
    expect(await calls(page, "scanJoinCode")).toHaveLength(1);
    expect(await calls(page, "scanSourceLinkCode")).toEqual([]);
    await noComparison(page);
    await fits(page);
    await shot(page, "6-join-scan-pictures", testInfo);
  });
});

test.describe("a request from outside a link by code (spike #474 question 1)", () => {
  test("is a sign-in to review, with This was not me, and To link it, scan its code", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "devices&request"));
    const sheet = page.getByTestId("approve-link");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("heading", { level: 2 }).first()).toHaveText("New sign-in");
    await expect(sheet).toContainText("A device signed in with your profile key");
    await expect(sheet).toContainText("To link it, scan its code.");
    await expect(sheet.getByTestId("outside-scan")).toHaveText("Scan its code");
    await expect(sheet.getByTestId("mismatch")).toHaveText("This was not me");
    await expect(sheet.getByTestId("not-now")).toHaveText("Not now");
    // MDK has the emoji, and they are not shown.
    for (const { emoji } of fakeLinkCode) await expect(sheet).not.toContainText(emoji);
    await noComparison(page);
    await fits(page);
    await shot(page, "7-outside-request", testInfo);
    // Scan its code: Link a new device, which scans the new device's code.
    await sheet.getByTestId("outside-scan").click();
    await expect(sheet).toHaveCount(0);
    const link = page.getByTestId("code-link-sheet");
    await expect(link.getByTestId("link-warning")).toBeVisible();
    expect(await calls(page, "linkDevice")).toEqual([]);
    expect(await calls(page, "declineDeviceLink")).toEqual([]);
  });

  test("is listed under Sign-ins to review, and on the chat list", async ({ page }, testInfo) => {
    await page.goto(app(testInfo, "devices&request"));
    await page.getByTestId("approve-link").getByRole("button", { name: "Close" }).last().click();
    const banner = page.getByTestId("device-banner");
    await expect(banner).toContainText("New sign-in");
    await expect(banner).toContainText("Signed in with your profile key. To link it, scan its code.");
    await fits(page);
    await shot(page, "8-outside-banner", testInfo);
    await openDevices(page, testInfo);
    await expect(page.getByRole("heading", { name: "Sign-ins to review" })).toBeVisible();
    const row = page.getByTestId("link-request");
    await expect(row).toContainText("New sign-in");
    await expect(row).toContainText("Signed in with your profile key. To link it, scan its code.");
    await fits(page);
    await shot(page, "9-outside-listed", testInfo);
  });
});
