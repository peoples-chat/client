// SPDX-License-Identifier: AGPL-3.0-only
// Where calls start (#997): the voice and video buttons of a chat of two's header (m-chat 1.5.1, d-chats 2.1.1), the Voice
// and Video round buttons of its details (m-contact 1.6.1, d-details 2.1.2), none in a build without a call engine, and
// the line a call that is over leaves in its chat. On the design's chats, where Astrid Holm is the first chat of two.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/997/${name}-${project.name}.png`, animations: "disabled" });
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
type WithFake = { fake: FakeBackend };

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** The names of the buttons in `area`, in order. */
const labels = (area: Locator) =>
  area.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent));

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  // The page's clock stands still and moves only when the test moves it: the fake back end connects, rings out and
  // counts the call's time on it, so with a running clock a busy machine let a call move on before the test had read the
  // state it was in (#1073, #1075).
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
});

/**
 * The design's chats; a chat's details need the fake's own people, whose keys are real (`/`, where Ana is the chat of
 * two).
 */
async function openChat(page: Page, title: string, query = "", path = "/tests/browser/calls/index.html") {
  await page.goto(`${path}${query}`);
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
}

const header = (page: Page) => page.locator(".pane-header");

/** On a phone the title opens the details (m-chat has no details button); on a computer the header's button does. */
const openDetails = (page: Page, testInfo: TestInfo) =>
  page.getByTestId(isDesktop(testInfo) ? "open-chat-details" : "open-details").click();

test("a chat of two: video, then voice, then Search, and the details beside on a computer (1.5.1, 2.1.1)", async ({
  page,
}, testInfo) => {
  await openChat(page, "Astrid Holm");
  await expect(page.getByTestId("chat-call-video")).toBeVisible();
  // After Back and the title, which is a button too.
  const names = (await labels(header(page))).filter((name) => name !== "Back" && !name?.includes("Astrid Holm"));
  // d-chats: video, voice, search, details; m-chat draws the calls where the details button is, and its title opens them.
  expect(names).toEqual(
    isDesktop(testInfo)
      ? ["Start a video call", "Start a voice call", "Search messages", "Chat details"]
      : ["Start a video call", "Start a voice call", "Search messages"],
  );
  // The whole name fits beside them.
  await expect(page.getByTestId("chat-title")).toHaveText("Astrid Holm");
  const titleFits = await page
    .getByTestId("chat-title")
    .evaluate((element) => element.scrollWidth <= element.clientWidth);
  expect(titleFits).toBe(true);
  // The design's 44 px buttons.
  for (const id of ["chat-call-video", "chat-call-voice"]) {
    const box = await page.getByTestId(id).boundingBox();
    expect([Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]).toEqual([44, 44]);
  }
  // The title keeps its room: nothing overlaps it.
  const title = await page.getByTestId("chat-title").boundingBox();
  const video = await page.getByTestId("chat-call-video").boundingBox();
  expect((title?.x ?? 0) + (title?.width ?? 0)).toBeLessThanOrEqual(video?.x ?? 0);
  await fits(page);
  await shot(page, "chat-header", testInfo);
});

test("a group has one call button, Start a group call (m-group-chat, #1013); a build without a call engine has none", async ({
  page,
}, testInfo) => {
  await openChat(page, "Familien");
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await expect(page.getByTestId("chat-call-group")).toHaveAccessibleName("Start a group call");
  await expect(page.getByTestId("chat-call-voice")).toHaveCount(0);
  await expect(page.getByTestId("chat-call-video")).toHaveCount(0);
  // A group keeps its details button beside the call, on a phone too.
  await expect(page.getByTestId("open-group-details")).toBeVisible();
  await fits(page);

  await openChat(page, "Ana", "?calls=none", "/");
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await expect(page.getByTestId("chat-call-voice")).toHaveCount(0);
  await expect(page.getByTestId("chat-call-video")).toHaveCount(0);
  await page.getByTestId("open-chat-details").click();
  await expect(page.getByTestId("chat-details-mute")).toBeVisible();
  await expect(page.getByTestId("chat-details-voice")).toHaveCount(0);
  await expect(page.getByTestId("chat-details-video")).toHaveCount(0);
  await fits(page);
  await shot(page, "no-engine-details", testInfo);
});

test("the voice button rings Astrid; once answered and hung up, the chat has the call's line", async ({ page }, testInfo) => {
  await openChat(page, "Astrid Holm");
  await page.getByTestId("chat-call-voice").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-status")).toHaveText("Ringing…");
  expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("startCall").map((args) => args[2]))).toEqual([
    false,
  ]);
  // The call's length comes from the page's clock: paused, so that a slow machine adds no real seconds to it.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  await page.evaluate(() => {
    const { calling } = (window as unknown as WithFake).fake;
    calling.answer(calling.liveCallId() ?? "");
  });
  await page.clock.runFor(1_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  await page.clock.runFor(4 * 60_000 + 11_000);
  await page.getByTestId("call-end").click();
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  const line = page.getByTestId("call-line").last();
  await expect(line).toHaveText("Voice call, 4:12");
  await expect(line).toBeInViewport();
  await expect(line).not.toHaveAttribute("data-missed");
  await fits(page);
  await shot(page, "line-answered", testInfo);
});

test("the video button rings as a video call; a call nobody took leaves a raspberry Missed line", async ({ page }, testInfo) => {
  await openChat(page, "Astrid Holm");
  await page.getByTestId("chat-call-video").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("startCall").map((args) => args[2]))).toEqual([
    true,
  ]);
  // Nobody answers: it rings out after 30 seconds.
  await page.clock.runFor(30_000);
  await expect(page.getByTestId("call-line").last()).toHaveText("Video call, not answered");
  // The screen says "Missed call" for two seconds, then closes.
  await page.clock.runFor(2_000);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);

  // Astrid calls, and nobody takes it.
  await page.evaluate(() => (window as unknown as WithFake).fake.calling.ring());
  await expect(page.getByTestId("call-incoming")).toBeVisible();
  await page.clock.runFor(30_000);
  await expect(page.getByTestId("call-incoming")).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  const missed = page.getByTestId("call-line").last();
  await expect(missed).toHaveText("Missed voice call");
  await expect(missed).toHaveAttribute("data-missed", "true");
  // Raspberry, as a missed call in the call log: it is no alarm.
  const color = await missed.evaluate((element) => getComputedStyle(element).color);
  expect(["rgb(174, 42, 77)", "rgb(247, 160, 180)"]).toContain(color);
  await fits(page);
  await shot(page, "line-missed", testInfo);
});

test("the details: Voice, Video, Mute and Search, and Voice rings (1.6.1, 2.1.2)", async ({ page }, testInfo) => {
  await openChat(page, "Ana", "", "/");
  await openDetails(page, testInfo);
  const details = page.getByTestId("chat-details");
  await expect(page.getByTestId("chat-details-voice")).toBeVisible();
  const round = await details
    .locator(".profile-round")
    .evaluateAll((buttons) => buttons.map((button) => button.textContent));
  expect(round).toEqual(["Voice", "Video", "Mute", "Search"]);
  // In one row, left to right.
  const tops = await details.locator(".profile-round").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
  expect(new Set(tops.map(Math.round)).size).toBe(1);
  if (isDesktop(testInfo)) await expect(page.getByTestId("conversation")).toBeVisible();
  await fits(page);
  await shot(page, "contact-details", testInfo);

  await page.getByTestId("chat-details-voice").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await page.getByTestId("call-end").click();
  await page.getByTestId("chat-details-video").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  expect(await page.evaluate(() => (window as unknown as WithFake).fake.calls("startCall").map((args) => args[2]))).toEqual([
    false,
    true,
  ]);
});
