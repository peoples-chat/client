// SPDX-License-Identifier: AGPL-3.0-only
// The scanner over the browser's own camera, which shows a film with a real code.
import { chromium, expect, type Page, test as base, type TestInfo } from "@playwright/test";
import { systemChrome } from "../../playwright.config";
import { fakePeople } from "../../src/backend/fake/fixtures";
import { profileLink } from "../../src/features/profile/rules";
import { film } from "./lock/camera";

/** A page of a browser whose camera sees that code. Each code needs a browser of its own. */
const test = base.extend<{ sees: (code: string) => Promise<Page> }>({
  sees: async ({ baseURL, viewport, colorScheme }, use, testInfo) => {
    const browsers: Awaited<ReturnType<typeof chromium.launch>>[] = [];
    await use(async (code) => {
      const path = film(`${testInfo.project.name}-${testInfo.testId}`, code);
      const browser = await chromium.launch({
        channel: systemChrome ? "chrome" : undefined,
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          `--use-file-for-fake-video-capture=${path}`,
        ],
      });
      browsers.push(browser);
      const context = await browser.newContext({ baseURL, viewport, colorScheme, reducedMotion: "reduce", permissions: ["camera"] });
      return context.newPage();
    });
    for (const browser of browsers) await browser.close();
  },
});

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/257/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height]);
}

async function openScanner(page: Page, testInfo: TestInfo, query = "") {
  await page.goto(`/tests/browser/lock/index.html?${query}`);
  if (isDesktop(testInfo)) {
    // A tablet: beside the own code.
    await page.getByTestId("rail-profile").click();
    await page.getByTestId("open-share").click();
  } else {
    await page.getByTestId("new-chat").click();
    await page.getByTestId("new-chat-add-here").click();
  }
  await page.getByTestId("add-here-scan").click();
  await expect(page.getByTestId("add-here-scanner")).toBeVisible();
}

/** The camera that the page got last, as the page can still see it. */
const cameraState = (page: Page) => page.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.map((track) => track.readyState));

async function watchCameras(page: Page) {
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { tracks });
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
  });
}

test("a profile's code shows the profile; closing it scans on, and closing that turns the camera off", async ({ sees }, testInfo) => {
  const page = await sees(`marmot://profile/${fakePeople[3]?.npub}`);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await watchCameras(page);
  await openScanner(page, testInfo);
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await expect(page.getByTestId("profile-sheet").getByTestId("profile-name")).toBeVisible();
  await fits(page);
  await shot(page, "scan-profile", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("profile-sheet")).toBeHidden();
  await expect(page.getByTestId("scanner-hint")).toContainText("Scan a profile QR code");
  // The same code again, once it has waited.
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("add-here-scanner")).toBeHidden();
  expect(new Set(await cameraState(page))).toEqual(new Set(["ended"]));
  expect(errors).toEqual([]);
});

test("a message to who was scanned leaves the scanner", async ({ sees }, testInfo) => {
  const page = await sees(`https://on.peoples.chat/${fakePeople[3]?.npub}`);
  await openScanner(page, testInfo);
  await page.getByTestId("profile-message").click();
  for (const sheet of ["add-here", "profile-sheet", "new-chat-sheet"]) {
    await expect(page.getByTestId(sheet)).toBeHidden();
  }
});

// #392: one scan, and both are in a chat. The code is a one-time invite link (docs/invite-protocol.md).
test("a code with an invite starts the chat and opens it, with no profile on the way", async ({ sees }, testInfo) => {
  const person = fakePeople[3];
  const page = await sees(`${profileLink(person?.npub ?? "")}#AbCdEfGhIjKlMnOpQrSt-_`);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openScanner(page, testInfo);
  for (const sheet of ["add-here", "profile-sheet", "new-chat-sheet"]) {
    await expect(page.getByTestId(sheet)).toBeHidden();
  }
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
  await fits(page);
  await page.screenshot({ path: `evidence/392/scanned-invite-${testInfo.project.name}.png`, animations: "disabled" });
  expect(errors).toEqual([]);
});

test("the code the app shows, the web link, opens that profile in the app (#1114)", async ({ sees }, testInfo) => {
  const person = fakePeople[3];
  const page = await sees(profileLink(person?.npub ?? ""));
  await openScanner(page, testInfo);
  const sheet = page.getByTestId("profile-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("profile-name")).toHaveText("Dani Roe");
  await fits(page);
  await page.screenshot({ path: `evidence/1114/scan-own-code-${testInfo.project.name}.png`, animations: "disabled" });
});

test("another code gets a hint, and the camera stays on", async ({ sees }, testInfo) => {
  const page = await sees("https://example.com/menu");
  await openScanner(page, testInfo);
  await expect(page.getByTestId("scanner-hint")).toContainText("That QR code isn't a peoples.chat profile.");
  await expect(page.getByTestId("profile-sheet")).toBeHidden();
  await fits(page);
  await shot(page, "scan-hint", testInfo);
  // The Scan tab of "Add someone who is here" (#392).
  await expect(page.getByTestId("add-here-scan")).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: `evidence/392/scan-tab-${testInfo.project.name}.png`, animations: "disabled" });
});

test("the camera is off while the app is not in use", async ({ sees }, testInfo) => {
  const page = await sees("https://example.com/menu");
  await watchCameras(page);
  await openScanner(page, testInfo);
  await expect(page.getByTestId("scanner-hint")).toBeVisible();
  const scene = (phase: "active" | "inactive") =>
    page.evaluate((value) => window.backend.emit("scenePhaseChanged", { change: { phase: value, atMs: Date.now(), cover: 1 } }), phase);
  await scene("inactive");
  await expect(page.getByTestId("scanner-camera")).toBeHidden();
  // React stops it in the effects after the camera left the page, which can come a task later.
  await expect.poll(async () => new Set(await cameraState(page))).toEqual(new Set(["ended"]));
  await scene("active");
  await expect(page.getByTestId("scanner-hint")).toBeVisible();
  expect((await cameraState(page)).at(-1)).toBe("live");
});

base("a camera that may not be used", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const access of ["denied", "restricted"] as const) {
    await openScanner(page, testInfo, `camera=${access}`);
    await expect(page.getByTestId(`scanner-${access}`)).toBeVisible();
    await fits(page);
    await shot(page, `scan-${access}`, testInfo);
  }
  await openScanner(page, testInfo, "camera=denied");
  const refused = page.evaluate(() => Object.assign(window.backend.commands, { openAppSettings: async () => false }));
  await refused;
  await page.getByTestId("scanner-recover").click();
  await expect(page.getByText("Couldn’t open Settings.")).toBeVisible();
  await fits(page);
  await shot(page, "scan-settings-failed", testInfo);
});

base("a camera that is not there, in use, or does not answer", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const answer = (name: string) =>
    page.addInitScript((error) => {
      navigator.mediaDevices.getUserMedia = () =>
        error === "" ? new Promise(() => {}) : Promise.reject(new DOMException("", error));
    }, name);
  for (const [name, failure] of [["NotFoundError", "noCamera"], ["NotReadableError", "cameraInUse"]] as const) {
    await answer(name);
    await openScanner(page, testInfo);
    await expect(page.getByTestId(`scanner-${failure}`)).toBeVisible();
    await fits(page);
    await shot(page, `scan-${failure}`, testInfo);
  }
  await answer("");
  await openScanner(page, testInfo);
  await expect(page.getByText("Preparing camera")).toBeVisible();
  await shot(page, "scan-preparing", testInfo);
});
