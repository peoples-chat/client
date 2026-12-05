// SPDX-License-Identifier: AGPL-3.0-only
// A part of the screen that throws while rendering says so, and the rest of the app stays (#951).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/951/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

let logged: string[];
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  logged = [];
  page.on("console", (message) => logged.push(message.text()));
});

async function open(page: Page, broken: string) {
  await page.goto(`/tests/browser/render-failure/index.html?broken=${broken}`);
  await page.getByTestId("chat-Weekend trip").click();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

/** Inside the window, and with room for all of its text. */
async function whole(page: Page, testId: string) {
  const size = page.viewportSize();
  // While the first pages of a chat come, a timeline that failed is tried again and stood in for anew: the element is
  // another one from one look to the next.
  await expect(async () => {
    const box = await page.getByTestId(testId).boundingBox({ timeout: 2000 });
    if (!box || !size) throw new Error(`${testId} is not drawn`);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    const roomy = await page
      .getByTestId(testId)
      .evaluate((element) => element.scrollWidth <= element.clientWidth, undefined, { timeout: 2000 });
    expect(roomy).toBe(true);
  }).toPass();
}

/** What was thrown is written nowhere, on the screen or in the console. */
async function saysNoMore(page: Page) {
  await expect(page.locator("body")).not.toContainText("never shown");
  expect(logged.join("\n")).not.toContain("never shown");
  expect(logged).toContain("A part of the screen could not be shown: TypeError");
}

test("a pane that throws says so, with the list beside it or the way back", async ({ page }, testInfo) => {
  await open(page, "pane");
  const failed = page.getByTestId("pane-failed");
  await expect(failed).toContainText("Something went wrong");
  await expect(failed).toContainText("This part of the app couldn’t be shown.");
  await whole(page, "pane-failed");
  await fits(page);
  await saysNoMore(page);
  if (isDesktop(testInfo)) {
    await expect(page.getByTestId("rail")).toBeVisible();
    await expect(page.getByTestId("chat-Weekend trip")).toBeVisible();
  } else {
    await expect(page.getByTestId("back")).toBeVisible();
  }
  await shot(page, "pane", testInfo);

  if (!isDesktop(testInfo)) {
    await page.getByTestId("back").click();
    await expect(page.getByTestId("chat-Weekend trip")).toBeVisible();
    await expect(failed).toHaveCount(0);
    await page.getByTestId("chat-Weekend trip").click();
  }
  await failed.getByTestId("retry").click();
  await expect(failed).toBeVisible();
  await page.evaluate(() => window.mend());
  await failed.getByTestId("retry").click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByTestId("timeline-row").first()).toBeAttached();
});

test("details that throw say so, and the chat stays", async ({ page }, testInfo) => {
  await open(page, "details");
  await page.getByTestId("open-details").click();
  const failed = page.getByTestId("details-failed");
  await expect(failed).toContainText("Something went wrong");
  await whole(page, "details-failed");
  await fits(page);
  await saysNoMore(page);
  if (isDesktop(testInfo)) {
    await expect(page.getByTestId("timeline-row").first()).toBeVisible();
    await expect(page.getByTestId("chat-Weekend trip")).toBeVisible();
  }
  await shot(page, "details", testInfo);

  await page.getByTestId(isDesktop(testInfo) ? "details-close" : "details-back").click();
  await expect(page.getByTestId("details")).toHaveCount(0);
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
  await page.getByTestId("open-details").click();
  await page.evaluate(() => window.mend());
  await failed.getByTestId("retry").click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Chat details" })).toBeVisible();
});

test("a timeline that throws says so between the header and the composer", async ({ page }, testInfo) => {
  await open(page, "timeline");
  const failed = page.getByTestId("timeline-failed");
  await expect(failed).toContainText("Couldn’t show the messages");
  await whole(page, "timeline-failed");
  await fits(page);
  await saysNoMore(page);
  await expect(page.getByRole("heading", { name: "Weekend trip" })).toBeVisible();
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("pane-failed")).toHaveCount(0);
  await shot(page, "timeline", testInfo);

  await failed.getByTestId("retry").click();
  await expect(failed).toBeVisible();
  // Other messages are tried without being asked: here the next one that comes.
  await page.evaluate(() => {
    window.mend();
    window.receive("See you there");
  });
  await expect(failed).toHaveCount(0);
  await expect(page.getByTestId("timeline-row").last()).toContainText("See you there");
});

test("one message that throws says so among the others", async ({ page }, testInfo) => {
  await open(page, "row");
  const failed = page.getByTestId("timeline-row-failed");
  await expect(failed).toHaveCount(1);
  await expect(failed).toHaveText("This message can’t be shown");
  await expect(failed).toBeVisible();
  await whole(page, "timeline-row-failed");
  await fits(page);
  await saysNoMore(page);
  const rows = page.getByTestId("timeline-row");
  expect(await rows.count()).toBeGreaterThan(3);
  // It is the third from the end, and the two after it are drawn.
  const count = await rows.count();
  await expect(rows.nth(count - 3).getByTestId("timeline-row-failed")).toHaveCount(1);
  await expect(rows.nth(count - 1).locator(".bubble")).toBeVisible();
  await expect(rows.nth(count - 2).locator(".bubble")).toBeVisible();
  await expect(page.getByTestId("timeline-failed")).toHaveCount(0);
  // Between its neighbours, not over them.
  const [above, own, below] = await Promise.all(
    [count - 4, count - 3, count - 2].map((index) => rows.nth(index).boundingBox()),
  );
  if (!above || !own || !below) throw new Error("the rows are not drawn");
  expect(own.y).toBeGreaterThanOrEqual(above.y + above.height);
  expect(below.y).toBeGreaterThanOrEqual(own.y + own.height);
  await shot(page, "row", testInfo);
});

test("anything else that throws leaves no blank window: the app says so and reloads", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/render-failure/index.html?broken=app");
  const failed = page.getByTestId("app-crashed");
  await expect(failed).toContainText("Something went wrong");
  await expect(failed).toContainText("The app ran into a problem. Reload it to continue.");
  await whole(page, "app-crashed");
  await fits(page);
  await saysNoMore(page);
  await shot(page, "app", testInfo);

  // The page starts again. Here it is still broken; in the app it starts from what the back end holds.
  const loaded = page.waitForEvent("load");
  await failed.getByRole("button", { name: "Reload" }).click();
  await loaded;
  await expect(failed).toBeVisible();
});
