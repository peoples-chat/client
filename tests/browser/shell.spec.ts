// SPDX-License-Identifier: AGPL-3.0-only
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";
import { stopClock } from "./clock";
import { toSettings } from "./shell/toSettings";

const withScreens = "/tests/browser/shell/index.html";
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/208/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("shell", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  const desktop = isDesktop(testInfo);
  const dark = testInfo.project.name.endsWith("dark");
  await expect(page.getByTestId("shell")).toBeVisible();

  // One column on a phone; rail, list and main pane on a desktop.
  await expect(page.getByTestId("list")).toBeVisible();
  for (const [name, visible] of [["rail", desktop], ["main", desktop], ["tabs", !desktop]] as const) {
    await expect(page.getByTestId(name)).toBeVisible({ visible });
  }
  const list = await page.getByTestId("list").boundingBox();
  expect(list?.width).toBe(desktop ? 300 : page.viewportSize()?.width);
  if (desktop) expect((await page.getByTestId("rail").boundingBox())?.width).toBe(68);

  // The colours follow the system.
  await expect(page.locator("body")).toHaveCSS("background-color", dark ? "rgb(31, 22, 23)" : "rgb(244, 234, 214)");
  await fits(page);

  await expect(page.getByText("Weekend trip")).toHaveCount(1);
  await shot(page, "chats", testInfo);
  await page.getByTestId(desktop ? "rail-calls" : "tab-calls").click();
  // Calls are off on a device until turned on in Developer tools (#508): the section says so, once.
  await expect(page.getByText("Calls are off for now")).toHaveCount(1);
  await shot(page, "calls-empty", testInfo);

  // The fake back end answers.
  await toSettings(page, desktop);
  await expect(page.getByTestId("version")).toHaveText("Version 0.1.0");
  await shot(page, "settings", testInfo);
  expect(errors).toEqual([]);
});

/**
 * The back end the page talks to, the fake's or the dev host's, as the page's address made it. Only the page's calls can
 * be held or refused there: the start itself is the core's, which the page opens with `openRoot`.
 */
type Gated = {
  gate(name: "openRoot"): { release(): void } | undefined;
  hold(name: "openRoot"): unknown;
  refuse(name: "openRoot", times?: number): void;
};
type WithGates = { host?: Gated; fake?: Gated };

test("starting, failed, retrying and started", async ({ page }, testInfo) => {
  await page.goto("/?hold=openRoot");
  await expect(page.getByRole("status").filter({ hasText: "Starting peoples.chat" })).toBeVisible();
  await fits(page);
  await shot(page, "starting", testInfo);

  await page.goto("/?refuse=openRoot");
  await expect(page.getByRole("alert")).toContainText("Startup failed");
  await expect(page.getByRole("alert")).toContainText("The secure runtime isn't ready yet. Try again in a moment.");
  await fits(page);
  await shot(page, "failed", testInfo);
  // With the keyboard: Retry is the first and only stop. The app is covered until the core has said how the app lock is:
  // the alert is there to see once the cover is gone, and the keys start at the top of the page then, not where the
  // cover was.
  await expect(page.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("retry")).toBeFocused();
  await page.evaluate(() => {
    const found = window as unknown as WithGates;
    (found.host ?? found.fake)?.hold("openRoot");
  });
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("retry")).toHaveAttribute("aria-busy", "true");
  await shot(page, "retrying", testInfo);

  await page.goto("/?refuse=openRoot");
  await page.getByTestId("retry").click();
  await expect(page.getByTestId("retry")).not.toHaveAttribute("aria-busy");
  await expect(page.getByRole("alert")).toContainText("Startup failed");

  // The first call is refused once it goes on; Retry's is answered.
  await page.goto("/?hold=openRoot");
  await page.evaluate(() => {
    const found = window as unknown as WithGates;
    const backend = found.host ?? found.fake;
    backend?.refuse("openRoot", 1);
    backend?.gate("openRoot")?.release();
  });
  await expect(page.getByRole("alert")).toContainText("Startup failed");
  await page.getByTestId("retry").click();
  await expect(page.getByTestId("shell")).toBeVisible();
});

test("settings loading and failed", async ({ page }, testInfo) => {
  await page.goto("/?hold=appInfo");
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("version-loading")).toBeVisible();
  await shot(page, "settings-loading", testInfo);
  await page.goto("/?refuse=appInfo");
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByRole("alert")).toHaveText("Something went wrong. Please try again.");
  await fits(page);
  await shot(page, "settings-failed", testInfo);
});

test("the layout changes at 900 px, and what is open stays open", async ({ page }) => {
  await page.setViewportSize({ width: 899, height: 800 });
  await page.goto(withScreens);
  await expect(page.getByTestId("tabs")).toBeVisible();
  await expect(page.getByTestId("rail")).toBeHidden();
  await page.getByTestId("row-Sofie Lund").click();
  await expect(page.getByTestId("list")).toBeHidden();
  await expect(page.getByTestId("tabs")).toBeHidden();

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.getByTestId("rail")).toBeVisible();
  await expect(page.getByTestId("list")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sofie Lund" })).toBeVisible();
  await fits(page);

  // The details take the pane's place until there is room beside it.
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("main")).toBeHidden();
  await expect(page.getByTestId("details-back")).toBeVisible();
  await page.setViewportSize({ width: 1167, height: 800 });
  await expect(page.getByTestId("main")).toBeHidden();
  await page.setViewportSize({ width: 1168, height: 800 });
  await expect(page.getByTestId("main")).toBeVisible();
  expect((await page.getByTestId("main").boundingBox())?.width).toBe(520);
  expect((await page.getByTestId("details").boundingBox())?.width).toBe(280);
  await fits(page);

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByTestId("details")).toBeVisible();
  await page.getByTestId("details-back").click();
  await page.getByTestId("back").click();
  await expect(page.getByTestId("list")).toBeVisible();
});

test("list, chat and details", async ({ page }, testInfo) => {
  const desktop = isDesktop(testInfo);
  await page.goto(withScreens);
  await expect(page.getByTestId("row-Sofie Lund")).toBeVisible();
  await shot(page, "list", testInfo);

  // With the keyboard, there and back.
  const row = page.getByTestId("row-Sofie Lund");
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Sofie Lund" })).toBeVisible();
  await expect(desktop ? row : page.getByTestId("main")).toBeFocused();
  await shot(page, "chat", testInfo);

  await page.getByTestId("open-details").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("details")).toBeFocused();
  await expect(page.getByTestId("main")).toBeVisible({ visible: desktop });
  await fits(page);
  await shot(page, "details", testInfo);
  await page.keyboard.press("Tab");
  await expect(page.getByTestId(desktop ? "details-close" : "details-back")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("details")).toBeHidden();
  await expect(page.getByTestId("open-details")).toBeFocused();

  if (!desktop) {
    await page.getByTestId("back").click();
    await expect(row).toBeFocused();
    await expect(page.getByTestId("tabs")).toBeVisible();
  }
});

test("the back button of the system goes back through the phone's stack", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a desktop shows the columns at once");
  // Low enough for the list to scroll that far.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto(withScreens);
  const list = page.getByTestId("list");
  const scrolled = () => list.locator(".list-body").evaluate((body) => body.scrollTop);
  await expect(page.getByTestId("row-Karen Winther")).toBeVisible();
  await list.locator(".list-body").evaluate((body) => body.scrollTo(0, 200));
  expect(await scrolled()).toBe(200);
  await page.getByTestId("row-Karen Winther").click();
  await page.getByTestId("open-details").click();
  await expect(page.getByTestId("details")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("details")).toBeHidden();
  await expect(page.getByTestId("main")).toBeVisible();
  await page.goBack();
  await expect(list).toBeVisible();
  await expect.poll(scrolled).toBe(200);

  // Our own back takes the history along.
  await toSettings(page, false);
  await expect.poll(() => page.evaluate(() => history.state?.depth)).toBe(1);
  await page.getByTestId("back").click();
  await expect.poll(() => page.evaluate(() => history.state?.depth ?? 0)).toBe(0);
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
});

test("the list can be made narrower, down to the avatars", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "a phone has one column");
  await page.goto(withScreens);
  const list = page.getByTestId("list");
  const handle = page.getByTestId("list-resizer");
  const width = async () => (await list.boundingBox())?.width;
  const drag = async (to: number) => {
    const box = await handle.boundingBox();
    if (!box) throw new Error("no handle");
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 400);
    await page.mouse.down();
    await page.mouse.move(x + (to - ((await width()) ?? 0)), 400, { steps: 4 });
    await page.mouse.up();
  };
  await expect(list).toBeVisible();
  await drag(270);
  await expect.poll(width).toBe(270);
  await drag(200);
  await expect.poll(width).toBe(250);
  await drag(100);
  await expect.poll(width).toBe(84);
  await fits(page);
  await shot(page, "list-avatars", testInfo);

  // It is remembered, and settings are never that narrow.
  await page.reload();
  await expect(list).toBeVisible();
  await expect.poll(width).toBe(84);
  await page.getByTestId("rail-profile").click();
  await expect.poll(width).toBe(250);
  await page.getByTestId("rail-chats").click();
  await expect.poll(width).toBe(84);

  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(width).toBe(250);
  await expect(handle).toHaveAttribute("aria-valuenow", "250");
});

test("a long list scrolls in its own column", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 500 });
  await page.goto(withScreens);
  await expect(page.getByTestId("row-Astrid Holm")).toBeVisible();
  await fits(page);
  await page.getByTestId("row-Ida Krogh").scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeInViewport();
  await expect(page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "tabs")).toBeInViewport();
});

test("toasts", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto(withScreens);
  await page.getByTestId("row-Sofie Lund").click();
  await stopClock(page);
  await page.getByTestId("toast-success").click();
  await expect(page.getByTestId("toast")).toHaveText("Copied");
  await page.getByTestId("toast-error").click();
  await expect(page.getByTestId("toast")).toContainText("Could not send");
  await fits(page);
  await shot(page, "toast", testInfo);
  // It goes with the app, not with the screen. On a phone it lies over the header, as in White Noise.
  if (isDesktop(testInfo)) await page.getByTestId("rail-calls").click();
  else await page.goBack();
  await page.clock.runFor(3999);
  await expect(page.getByTestId("toast")).toBeVisible();
  await page.clock.runFor(1);
  await expect(page.getByTestId("toast")).toBeHidden();
});

test("offline", async ({ page, context }, testInfo) => {
  await page.goto(withScreens);
  await expect(page.getByTestId("row-Sofie Lund")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByTestId("offline-band")).toHaveText("Waiting for internet connection");
  await fits(page);
  await shot(page, "offline", testInfo);
  await context.setOffline(false);
  await expect(page.getByTestId("offline-band")).toBeHidden();
});
