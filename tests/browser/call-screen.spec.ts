// SPDX-License-Identifier: AGPL-3.0-only
// Sharing the screen on a computer (#1068), board 2.1.5's Share screen: the picker of screens and windows, macOS's
// screen-recording permission, and "You are sharing your screen". The fake back end lists a screen and three windows
// (src/backend/fake/areas/calls.ts). At both widths, light and dark; a phone offers no Share screen.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

/** Without the pointer over a row, which would show its hover. */
async function shot(page: Page, name: string, { project }: TestInfo) {
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `evidence/1068/${name}-${project.name}.png`, animations: "disabled" });
}

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height]);
}

interface Calling {
  screen(options: { available?: boolean; access?: boolean }): void;
  sharedScreen(): { callId: string; source: { id: string } } | null;
  endScreenShare(): void;
}

type Fake = { fake: { calling: Calling } };

const shared = (page: Page) => page.evaluate(() => (window as unknown as Fake).fake.calling.sharedScreen());

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 6, 20, 15) });
});

/** A voice call to Astrid Holm, answered after 2 s and connected 1 s later. Answers its id. */
async function connected(page: Page, query = "") {
  await page.goto(`/tests/browser/calls/index.html?call=answered${query}`);
  await page.clock.runFor(100);
  const id = (await page.locator("[data-call-id]").first().getAttribute("data-call-id")) ?? "";
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  return id;
}

test("Share screen opens the picker; a window goes out in place of the camera until Stop sharing", async ({ page }, testInfo) => {
  const id = await connected(page);
  const button = page.getByTestId("call-screen");
  await expect(button).toHaveAccessibleName("Share screen");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  // In the header, before the speaker: under the call are the three that matter.
  const order = await page.locator(".call-screen button[data-testid]").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("data-testid")));
  expect(order).toEqual(["call-minimise", "call-screen", "call-speaker", "call-mute", "call-end", "call-camera"]);

  await button.click();
  const picker = page.getByTestId("screen-picker");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("heading", { name: "Share your screen" })).toBeVisible();
  await expect(picker).toContainText("The other person sees what you choose instead of your camera.");
  await expect(picker.getByRole("region", { name: "Screens" }).getByRole("button")).toHaveText(["Entire screen"]);
  await expect(picker.getByRole("region", { name: "Windows" }).getByRole("button")).toHaveText([
    "Notes: Summer trip",
    "Photos",
    "Calendar: August",
  ]);
  await page.clock.runFor(400);
  await shot(page, "picker", testInfo);

  await page.getByTestId("screen-source-window-101").click();
  await expect(picker).toHaveCount(0);
  await expect.poll(() => shared(page)).toEqual({ callId: id, source: { id: "101", kind: "window", title: "Notes: Summer trip" } });
  const screen = page.getByTestId("call-voice");
  await expect(screen).toHaveAttribute("data-video", "true");
  await expect(page.getByTestId("call-sharing")).toContainText("You are sharing your screen");
  await expect(page.getByTestId("call-shared-source")).toHaveText("Notes: Summer trip");
  await expect(page.getByTestId("call-tile-self")).toContainText("You");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toHaveAccessibleName("Stop sharing");
  await fits(page);
  await shot(page, "sharing", testInfo);

  // Minimised, the bar says the screen still goes out.
  await page.getByTestId("call-minimise").click();
  await expect(page.getByTestId("call-bar-hint")).toHaveText("You are sharing your screen");
  await page.getByTestId("call-bar-open").click();

  await page.getByTestId("call-sharing-stop").click();
  await expect(page.getByTestId("call-sharing")).toHaveCount(0);
  await expect(screen).toHaveAttribute("data-video", "false");
  await expect(button).toHaveAccessibleName("Share screen");
  expect(await shared(page)).toBeNull();
});

test("the whole screen, shared with the camera on, then the button stops it", async ({ page }) => {
  await connected(page);
  await page.getByTestId("call-screen").click();
  await page.getByTestId("screen-source-screen-0").click();
  await expect(page.getByTestId("call-shared-source")).toHaveText("Entire screen");
  await page.getByTestId("call-screen").click();
  await expect(page.getByTestId("call-sharing")).toHaveCount(0);
  expect(await shared(page)).toBeNull();
});

test("macOS refuses screen recording: the picker says where to allow it, with a button to System Settings", async ({ page }, testInfo) => {
  await connected(page);
  await page.evaluate(() => (window as unknown as Fake).fake.calling.screen({ access: false }));
  await page.getByTestId("call-screen").click();
  const access = page.getByTestId("screen-access");
  await expect(access).toContainText("Allow screen recording");
  await expect(access).toContainText(
    "To share your screen, allow peoples.chat in System Settings under Privacy & Security, Screen & System Audio Recording. Then quit peoples.chat and open it again.",
  );
  await expect(page.getByTestId("screen-access-open")).toHaveText("Open System Settings");
  await page.clock.runFor(400);
  await shot(page, "permission", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("screen-picker")).toHaveCount(0);
  await expect(page.getByTestId("call-sharing")).toHaveCount(0);
});

test("a shared window that is closed stops the sharing by itself", async ({ page }) => {
  await connected(page);
  await page.getByTestId("call-screen").click();
  await page.getByTestId("screen-source-window-102").click();
  await expect(page.getByTestId("call-sharing")).toBeVisible();
  await page.evaluate(() => (window as unknown as Fake).fake.calling.endScreenShare());
  await expect(page.getByTestId("call-sharing")).toHaveCount(0);
  await expect(page.getByTestId("call-screen")).toHaveAttribute("aria-pressed", "false");
});

test("a phone offers no Share screen, nor a call that still rings", async ({ page }) => {
  await page.goto("/tests/browser/calls/index.html?call=answered&phone");
  await page.clock.runFor(100);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-screen")).toHaveCount(0);
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-mute")).toBeVisible();
  await expect(page.getByTestId("call-screen")).toHaveCount(0);
});
