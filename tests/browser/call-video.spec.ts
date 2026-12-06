// SPDX-License-Identifier: AGPL-3.0-only
// Two-person video (#998), board 1.7.3's "Turn camera on" with the tiles of boards 1.7.4 and 2.1.5: the browser's fake
// camera (two of them, as a phone has) is this device's, and the fake back end plays Astrid Holm's camera. At both widths,
// light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream=device-count=2", "--use-fake-ui-for-media-stream"] },
  permissions: ["camera"],
});

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/998/${name}-${project.name}.png`, animations: "disabled" });

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height]);
}

interface Calling {
  peerCamera(id: string, on: boolean): void;
  isCameraOn(id: string): boolean;
  picturesSent(id: string): number;
}

type Fake = { fake: { calling: Calling } };

const isCameraOn = (page: Page, id: string) =>
  page.evaluate((call) => (window as unknown as Fake).fake.calling.isCameraOn(call), id);
const picturesSent = (page: Page, id: string) =>
  page.evaluate((call) => (window as unknown as Fake).fake.calling.picturesSent(call), id);
const peerCamera = (page: Page, id: string, on: boolean) =>
  page.evaluate(([call, value]) => (window as unknown as Fake).fake.calling.peerCamera(call, value), [id, on] as const);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
});

async function open(page: Page, call: "video" | "answered" | "incoming-video") {
  await page.goto(`/tests/browser/calls/index.html?call=${call}`);
  await page.clock.runFor(100);
  return (await page.locator("[data-call-id]").first().getAttribute("data-call-id")) ?? "";
}

/** Waits until this device's camera shows a picture in its tile. */
async function cameraShows(page: Page) {
  const local = page.getByTestId("call-local-video");
  await expect(local).toBeVisible();
  await expect
    .poll(() => local.evaluate((video: HTMLVideoElement) => video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0.3))
    .toBe(true);
  await page.clock.runFor(200);
}

/** Astrid answers after 2 s, and the call connects 1 s later. */
async function connect(page: Page) {
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
}

test("a video call: the camera is on from the start, then both cameras, Astrid large and You small on a phone, side by side on a computer", async ({ page }, testInfo) => {
  // The page's clock stands still while the ringing is looked at: Astrid answers 2 s after the call starts, and on a busy
  // machine opening the page and the camera took longer than that, so the call had been answered before "Ringing…" was
  // read (#1073). Her answer comes when `connect` moves the clock on.
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
  const id = await open(page, "video");
  const screen = page.getByTestId("call-voice");
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  const camera = page.getByTestId("call-camera");
  await expect(camera).toHaveAttribute("aria-pressed", "true");
  await expect(camera).toHaveAccessibleName("Turn camera off");
  // While it rings: this device's camera, and Astrid's picture in her tile.
  await expect(screen).toHaveAttribute("data-video", "true");
  await expect(page.getByTestId("call-local-video")).toBeVisible();
  await expect(page.getByTestId("call-tile-peer")).toContainText("Astrid Holm");
  await expect(page.getByTestId("call-tile-self")).toContainText("You");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
  await expect(page.getByTestId("call-status")).toHaveText("Ringing…");
  await expect(page.getByTestId("call-encrypted")).toHaveText("End-to-end encrypted");
  expect(await isCameraOn(page, id)).toBe(true);
  await cameraShows(page);
  await shot(page, "video-ringing", testInfo);
  // Still ringing however long the steps above took.
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-status")).toHaveText("Ringing…");

  // From here time runs again: the own camera's pictures are taken as its frames come.
  await page.clock.resume();
  await connect(page);
  await page.clock.runFor(500);
  await expect(page.getByTestId("call-remote-video")).toBeVisible();
  // This device's pictures reach the back end once connected.
  await page.clock.runFor(1_000);
  await expect.poll(() => picturesSent(page, id)).toBeGreaterThan(0);

  const peer = await page.getByTestId("call-tile-peer").boundingBox();
  const self = await page.getByTestId("call-tile-self").boundingBox();
  if (!peer || !self) throw new Error("no tiles");
  if (isDesktop(testInfo)) {
    // Side by side, of one size (d-call's grid).
    expect(Math.abs(peer.y - self.y)).toBeLessThan(1);
    expect(Math.abs(peer.height - self.height)).toBeLessThan(1);
    expect(self.x).toBeGreaterThan(peer.x + peer.width);
  } else {
    // You small, inside Astrid's tile.
    expect(self.width).toBeLessThan(peer.width / 2);
    expect(self.x).toBeGreaterThan(peer.x);
    expect(self.y + self.height).toBeLessThanOrEqual(peer.y + peer.height + 1);
  }
  await expect(page.getByTestId("call-status")).toHaveText(/^00:\d\d$/);
  await fits(page);
  await shot(page, "video-call", testInfo);
});

test("Turn camera on in a voice call: the button turns light and says Turn camera off; Off returns to the voice call", async ({ page }, testInfo) => {
  const id = await open(page, "answered");
  await connect(page);
  const screen = page.getByTestId("call-voice");
  const camera = page.getByTestId("call-camera");
  await expect(screen).toHaveAttribute("data-video", "false");
  await expect(camera).toHaveAccessibleName("Turn camera on");
  await expect(camera).toHaveAttribute("aria-pressed", "false");
  expect(await isCameraOn(page, id)).toBe(false);

  await camera.click();
  await expect(camera).toHaveAttribute("aria-pressed", "true");
  await expect(camera).toHaveAccessibleName("Turn camera off");
  await expect(page.getByTestId("call-local-video")).toBeVisible();
  await expect(screen).toHaveAttribute("data-video", "true");
  // Astrid's camera is off: her picture in her tile.
  await expect(page.getByTestId("call-remote-video")).toHaveCount(0);
  await expect(page.getByTestId("call-tile-peer")).toContainText("Astrid Holm");
  expect(await isCameraOn(page, id)).toBe(true);
  // The pressed button is the design's light one (m-call-group, d-call): the call's text colour, with its background's.
  const colours = await camera.evaluate((button) => {
    const screenStyle = getComputedStyle(button.closest(".call-screen") as Element);
    return [getComputedStyle(button).backgroundColor === screenStyle.color, getComputedStyle(button).color === screenStyle.backgroundColor];
  });
  expect(colours).toEqual([true, true]);
  await cameraShows(page);
  await fits(page);
  await shot(page, "camera-on", testInfo);

  await camera.click();
  await expect(camera).toHaveAttribute("aria-pressed", "false");
  await expect(screen).toHaveAttribute("data-video", "false");
  await expect(page.getByTestId("call-avatar")).toBeVisible();
  expect(await isCameraOn(page, id)).toBe(false);
  // The camera was let go of.
  expect(await page.evaluate(() => document.querySelectorAll("video").length)).toBe(0);
});

test("Astrid turns her camera on, then off: her picture, then the voice call again", async ({ page }, testInfo) => {
  const id = await open(page, "answered");
  await connect(page);
  await peerCamera(page, id, true);
  await page.clock.runFor(300);
  await expect(page.getByTestId("call-remote-video")).toBeVisible();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-video", "true");
  // This device's camera is off: the own picture in the small tile.
  await expect(page.getByTestId("call-local-video")).toHaveCount(0);
  await expect(page.getByTestId("call-tile-self")).toContainText("You");
  await expect(page.getByTestId("call-camera")).toHaveAttribute("aria-pressed", "false");
  await fits(page);
  await shot(page, "peer-camera", testInfo);

  await peerCamera(page, id, false);
  await page.clock.runFor(1_600);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-video", "false");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
});

test("Switch camera turns to the camera at the back, not mirrored, and back", async ({ page }, testInfo) => {
  await open(page, "video");
  const local = page.getByTestId("call-local-video");
  await expect(local).toHaveAttribute("data-facing", "user");
  await expect(local).toHaveClass(/call-picture-mirrored/);
  const button = page.getByTestId("call-switch-camera");
  await expect(button).toHaveAccessibleName("Switch camera");
  await button.click();
  await expect(local).toHaveAttribute("data-facing", "environment");
  await expect(local).not.toHaveClass(/call-picture-mirrored/);
  await expect(page.getByTestId("call-camera")).toHaveAttribute("aria-pressed", "true");
  if (!isDesktop(testInfo)) {
    await cameraShows(page);
    await shot(page, "switch-camera", testInfo);
  }
  await button.click();
  await expect(local).toHaveAttribute("data-facing", "user");
});

test("a video call that rings in starts with the camera on once taken", async ({ page }) => {
  const id = await open(page, "incoming-video");
  await expect(page.getByTestId("call-incoming")).toHaveAccessibleName("Video call from Astrid Holm");
  await expect(page.getByTestId("call-kind")).toHaveText("peoples.chat video call");
  // Ringing here, the camera is not opened yet.
  expect(await page.evaluate(() => document.querySelectorAll("video").length)).toBe(0);
  await page.getByTestId("call-accept").click();
  await expect(page.getByTestId("call-camera")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("call-local-video")).toBeVisible();
  await page.clock.runFor(1_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  await page.clock.runFor(300);
  await expect(page.getByTestId("call-remote-video")).toBeVisible();
  expect(await isCameraOn(page, id)).toBe(true);
});

test("a camera that is refused turns off and says why", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("refused", "NotAllowedError"));
  });
  await open(page, "answered");
  await connect(page);
  const camera = page.getByTestId("call-camera");
  await camera.click();
  await expect(page.getByTestId("call-camera-error")).toHaveText("Camera access denied. Enable it in Settings to use video in calls.");
  await expect(camera).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-video", "false");
  await fits(page);
  await shot(page, "camera-denied", testInfo);
});
