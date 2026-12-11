// SPDX-License-Identifier: AGPL-3.0-only
// Group calls as a mesh of up to four (#1013): the group call boards 1.7.4 (m-call-group) and 2.1.5 (d-call), and the
// "Call in progress … Join" banner of 1.5.7 (m-group-chat) and 2.1.3 (d-group). On the design's chats, where Familien is
// a group; the fake back end plays its members (Bo, Cleo and Dani by their profiles). At both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["camera"],
});

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1013/${name}-${project.name}.png`, animations: "disabled" });
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
type WithFake = { fake: FakeBackend };

const [, bo, cleo, dani] = fakePeople.map((person) => person.accountIdHex);

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([
    width,
    height,
  ]);
}

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
});

async function openFamilien(page: Page, query = "") {
  await page.goto(`/tests/browser/calls/index.html${query}`);
  await page.getByRole("button", { name: /^Familien/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Familien");
}

const join = (page: Page, callId: string, member: string | undefined, camera = true) =>
  page.evaluate(([call, who, on]) => (window as unknown as WithFake).fake.calling.join(call, who, { camera: on }), [
    callId,
    member ?? "",
    camera,
  ] as const);

/** Waits until this device's camera shows a picture in its tile. */
async function cameraShows(page: Page) {
  const local = page.getByTestId("call-local-video");
  await expect(local).toBeVisible();
  await expect
    .poll(() => local.evaluate((video: HTMLVideoElement) => video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0.3))
    .toBe(true);
  await page.clock.runFor(200);
}

const tileNames = (page: Page) =>
  page.getByTestId("call-tile-participant").locator(".call-tile-name").allTextContents();

test("a group video call: those who join get a tile each with their camera, beside You, up to four (1.7.4, 2.1.5)", async ({
  page,
}, testInfo) => {
  // At phone width, a phone: it cannot share its screen (#1068); a computer can.
  await openFamilien(page, isDesktop(testInfo) ? "" : "?phone");
  await page.getByTestId("chat-call-group").click();
  const screen = page.getByTestId("call-group");
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-name")).toHaveText("Familien");
  await expect(page.getByTestId("call-status")).toHaveText("Ringing…");
  // A group call is a video call: the camera is on from the start, as m-call-group's pressed "Turn camera off".
  await expect(page.getByTestId("call-camera")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("call-tile-self")).toContainText("You");
  // The group's buttons, in the design's order: camera, Mute, Speaker, Leave call.
  const buttons = await page
    .locator(".call-footer button")
    .evaluateAll((all) => all.map((button) => button.getAttribute("aria-label")));
  expect(buttons).toEqual(["Turn camera off", "Mute", "Speaker", "Leave call"]);
  const callId = (await screen.getAttribute("data-call-id")) ?? "";
  expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("startCall").map((args) => args[2]))).toEqual([
    true,
  ]);

  // Bo and Cleo join, their cameras on.
  await join(page, callId, bo);
  await join(page, callId, cleo);
  await page.clock.runFor(1_500);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-status")).toHaveText("3 people in the call");
  await expect.poll(() => tileNames(page)).toEqual(["Bo", "Cleo"]);
  await expect(page.getByTestId("call-remote-video")).toHaveCount(2);
  // Once taken, a computer offers Share screen between Mute and Speaker (d-call, #1068); a phone does not (m-call-group).
  const taken = await page
    .locator(".call-footer button")
    .evaluateAll((all) => all.map((button) => button.getAttribute("aria-label")));
  expect(taken).toEqual(
    isDesktop(testInfo)
      ? ["Turn camera off", "Mute", "Share screen", "Speaker", "Leave call"]
      : ["Turn camera off", "Mute", "Speaker", "Leave call"],
  );
  await cameraShows(page);
  // d-call's header says the call is encrypted; m-call-group's does not.
  await expect(page.getByTestId("call-encrypted")).toBeVisible({ visible: isDesktop(testInfo) });
  await fits(page);
  await shot(page, "group-call", testInfo);

  // Dani joins without a camera: four in the call, Dani's picture in place of a camera.
  await join(page, callId, dani, false);
  await page.clock.runFor(200);
  await expect(page.getByTestId("call-status")).toHaveText("4 people in the call");
  await expect.poll(() => tileNames(page)).toEqual(["Bo", "Cleo", "Dani"]);
  await expect(page.getByTestId("call-tiles")).toHaveAttribute("data-count", "4");
  await fits(page);
  await shot(page, "group-call-four", testInfo);

  // Cleo leaves: her tile goes.
  await page.evaluate(([call, who]) => (window as unknown as WithFake).fake.calling.leave(call, who), [callId, cleo ?? ""] as const);
  await page.clock.runFor(200);
  await expect.poll(() => tileNames(page)).toEqual(["Bo", "Dani"]);
  await expect(page.getByTestId("call-status")).toHaveText("3 people in the call");
});

test("leaving a group call leaves it to the others: the chat's banner says who is talking, and Join goes back in (1.5.7, 2.1.3)", async ({
  page,
}, testInfo) => {
  await openFamilien(page);
  await page.evaluate(() => (window as unknown as WithFake).fake.calling.play("group"));
  const screen = page.getByTestId("call-group");
  await page.clock.runFor(3_500);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect.poll(() => tileNames(page)).toEqual(["Bo", "Cleo"]);
  await page.getByTestId("call-end").click();
  await expect(screen).toHaveCount(0);

  const banner = page.getByTestId("call-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Call in progress");
  await expect(page.getByTestId("call-banner-who")).toHaveText("Bo and Cleo are talking");
  await expect(page.getByTestId("call-banner-join")).toBeEnabled();
  // Under the chat's header, above the messages, as m-group-chat and d-group draw it.
  const headerBottom = await page.locator(".pane-header").evaluate((element) => element.getBoundingClientRect().bottom);
  const bannerTop = await banner.evaluate((element) => element.getBoundingClientRect().top);
  expect(bannerTop).toBeGreaterThanOrEqual(headerBottom - 1);
  await fits(page);
  await shot(page, "banner", testInfo);

  await page.getByTestId("call-banner-join").click();
  await expect(screen).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.clock.runFor(1_500);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect.poll(() => tileNames(page)).toEqual(["Bo", "Cleo"]);
});

test("a call with four people in it is full: the banner says so plainly and offers no Join", async ({ page }, testInfo) => {
  await openFamilien(page, "?call=group-full");
  await expect(page.getByTestId("call-banner")).toHaveAttribute("data-full", "true");
  await expect(page.getByTestId("call-banner-who")).toHaveText("The call is full");
  await expect(page.getByTestId("call-banner-join")).toBeDisabled();
  await fits(page);
  await shot(page, "banner-full", testInfo);
});
