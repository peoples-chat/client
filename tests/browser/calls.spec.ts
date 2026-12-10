// SPDX-License-Identifier: AGPL-3.0-only
// The call screens (#995): boards 1.7.2 Incoming call and 1.7.3 Voice call, and the bar of a minimised call, at both
// widths, light and dark, over the fake back end's calls (src/backend/fake/areas/calls.ts). Astrid Holm is the first chat
// of two, so she is the one who calls and is called.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/995/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** The names of the buttons on a screen, in order. */
const labels = (screen: Locator) =>
  screen.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));

/** Size of a button, as drawn. */
const sizeOf = async (page: Page, testId: string) => {
  const box = await page.getByTestId(testId).boundingBox();
  return box && [Math.round(box.width), Math.round(box.height)];
};

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  // The page's clock stands still and moves only when the test moves it: the fake back end answers, connects, rings out
  // and counts the call's time on it, so with a running clock a busy machine let a call move on before the test had read
  // the state it was in (#1073, #1075).
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
});

async function open(page: Page, call: "incoming" | "answered" | "failed") {
  await page.goto(`/tests/browser/calls/index.html?call=${call}`);
  // The fake plays the call once the account follows its calls, after a moment.
  await page.clock.runFor(100);
}

async function ringing(page: Page) {
  await open(page, "incoming");
  const screen = page.getByTestId("call-incoming");
  await expect(screen).toBeVisible();
  return screen;
}

async function connected(page: Page) {
  await ringing(page);
  await page.getByTestId("call-accept").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connecting");
  await page.clock.runFor(1_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
}

test("an incoming call: Decline 68, Message 56, Accept 68 and End-to-end encrypted (1.7.2)", async ({ page }, testInfo) => {
  const screen = await ringing(page);
  await expect(screen).toHaveAccessibleName("Voice call from Astrid Holm");
  await expect(page.getByTestId("call-kind")).toHaveText("peoples.chat voice call");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
  await expect(page.getByTestId("call-encrypted")).toHaveText("End-to-end encrypted");
  await expect.poll(() => labels(screen)).toEqual(["Decline", "Message", "Accept"]);
  await expect(screen.getByRole("button", { name: "Decline" })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Message" })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Accept" })).toBeVisible();
  expect(await sizeOf(page, "call-decline")).toEqual([68, 68]);
  expect(await sizeOf(page, "call-message")).toEqual([56, 56]);
  expect(await sizeOf(page, "call-accept")).toEqual([68, 68]);
  // In order, left to right.
  const left = async (id: string) => (await page.getByTestId(id).boundingBox())?.x ?? 0;
  expect(await left("call-decline")).toBeLessThan(await left("call-message"));
  expect(await left("call-message")).toBeLessThan(await left("call-accept"));
  // Always dark: the design's call background in light as in dark.
  const background = await screen.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(["rgb(15, 22, 18)", "rgb(11, 17, 14)"]).toContain(background);
  await fits(page);
  await shot(page, "incoming", testInfo);
});

test("Accept: connecting, then the voice call with its timer and buttons (1.7.3)", async ({ page }, testInfo) => {
  await ringing(page);
  await page.getByTestId("call-accept").click();
  const screen = page.getByTestId("call-voice");
  await expect(page.getByTestId("call-incoming")).toHaveCount(0);
  await expect(page.getByTestId("call-status")).toHaveText("Connecting…");
  await page.clock.runFor(1_000);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-status")).toHaveText("00:00");
  await page.clock.runFor(4 * 60_000 + 12_000);
  await expect(page.getByTestId("call-status")).toHaveText("04:12");
  await expect(screen).toHaveAccessibleName("Call with Astrid Holm");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
  await expect(page.getByTestId("call-encrypted")).toHaveText("End-to-end encrypted");
  // On a computer, Share screen follows Mute once the call was taken (2.1.5, #1068).
  await expect
    .poll(() => labels(screen))
    .toEqual(["Minimise call", "Speaker", "Turn camera on", "Mute", "Share screen", "End call"]);
  for (const id of ["call-speaker", "call-camera", "call-mute", "call-screen", "call-end"]) expect(await sizeOf(page, id)).toEqual([60, 60]);
  await fits(page);
  await shot(page, "voice", testInfo);
});

// The camera opens the browser's camera since #998: call-video.spec.ts turns it on and off.
test("Speaker and Mute go on and off", async ({ page }) => {
  await connected(page);
  for (const id of ["call-speaker", "call-mute"]) {
    const button = page.getByTestId(id);
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
  await page.getByTestId("call-mute").click();
  await expect(page.getByTestId("call-mute")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("call-speaker")).toHaveAttribute("aria-pressed", "true");
});

test("Minimise leaves a bar over the app, which opens the call again", async ({ page }, testInfo) => {
  await connected(page);
  await page.clock.runFor(65_000);
  await page.getByTestId("call-minimise").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  const bar = page.getByTestId("call-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Astrid Holm");
  await expect(page.getByTestId("call-bar-status")).toHaveText("01:05");
  // The app is usable under it, and starts below it.
  const chat = page.getByTestId(`chat-${(1).toString(16).padStart(32, "0")}`);
  await expect(chat).toBeVisible();
  const barBox = await bar.boundingBox();
  const appBox = await page.locator(".app-root").boundingBox();
  expect(appBox?.y).toBeGreaterThanOrEqual((barBox?.y ?? 0) + (barBox?.height ?? 0) - 1);
  await fits(page);
  await shot(page, "bar", testInfo);

  await page.getByTestId("call-bar-open").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-bar")).toHaveCount(0);
});

test("End call in the bar hangs up", async ({ page }) => {
  await connected(page);
  await page.getByTestId("call-minimise").click();
  await page.getByTestId("call-bar-end").click();
  await expect(page.getByTestId("call-bar")).toHaveCount(0);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});

test("End call hangs up and closes the screen at once", async ({ page }) => {
  await connected(page);
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  await expect(page.getByTestId("call-bar")).toHaveCount(0);
});

test("Decline refuses the call and closes the screen", async ({ page }) => {
  await ringing(page);
  await page.getByTestId("call-decline").click();
  await expect(page.getByTestId("call-incoming")).toHaveCount(0);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});

test("Message declines the call and opens the chat with the caller", async ({ page }) => {
  await ringing(page);
  await page.getByTestId("call-message").click();
  await expect(page.getByTestId("call-incoming")).toHaveCount(0);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  await expect(page.getByTestId("conversation")).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText("Astrid Holm");
});

test("A caller who stops before it is taken: Missed call, for a moment", async ({ page }) => {
  await ringing(page);
  await page.evaluate(() => {
    const { fake } = window as unknown as { fake: { calling: { hangUp(id: string): void } } };
    const id = document.querySelector("[data-call-id]")?.getAttribute("data-call-id") ?? "";
    fake.calling.hangUp(id);
  });
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "missed");
  await expect(page.getByTestId("call-status")).toHaveText("Missed call");
  await expect(page.getByRole("button", { name: "End call" })).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
});

test("An outgoing call: Ringing… until it is answered, then the timer", async ({ page }) => {
  await open(page, "answered");
  const screen = page.getByTestId("call-voice");
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-status")).toHaveText("Ringing…");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
  await expect.poll(() => labels(screen)).toEqual(["Minimise call", "Speaker", "Turn camera on", "Mute", "End call"]);
  await page.clock.runFor(2_000);
  await expect(page.getByTestId("call-status")).toHaveText("Connecting…");
  await page.clock.runFor(1_000);
  await expect(page.getByTestId("call-status")).toHaveText("00:00");
});

// What follows, Try again, Voice message and Close, is in call-failed.spec.ts (UI spec U27).
test("A connection that fails: Call failed, which stays until it is closed", async ({ page }) => {
  await open(page, "failed");
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-failed")).toBeVisible();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("call-failed")).toBeVisible();
});
