// SPDX-License-Identifier: AGPL-3.0-only
// The + of the app on a computer (#969): Photos and Videos and Files open the system's open panel through the back end, and the
// chosen files go into the tray and out with the message. On a Mac (#1078) Photos and Videos opens the Photos picker instead,
// as on a phone. Over the fake (`?dialog`, a Mac at first), at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo, issue = 969) =>
  page.screenshot({ path: `evidence/${issue}/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/attach/index.html?chat=Weekend%20trip${search}`);
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const plus = (page: Page) => page.getByTestId("attach-button");
const tiles = (page: Page) => page.getByTestId("attach-tile");

/** The options + shows, by their names. */
async function options(page: Page, testInfo: TestInfo) {
  await plus(page).click();
  if (isDesktop(testInfo)) return page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem");
  return page.getByTestId("attach-sheet").locator(".attach-option");
}

async function choose(page: Page, testInfo: TestInfo, option: "photosAndVideos" | "files") {
  await plus(page).click();
  if (isDesktop(testInfo)) {
    await page.getByRole("menuitem", { name: option === "files" ? "File" : "Photos and videos" }).click();
  } else {
    await page.getByTestId(`attach-option-${option}`).click();
  }
}

test("the app on a computer offers Photos and Videos and Files; a phone its camera and library; a browser files", async ({ page }, testInfo) => {
  await open(page, "&dialog");
  await expect(await options(page, testInfo)).toHaveText(["Photos and videos", "File"]);
  await shot(page, "menu", testInfo);

  await open(page, "&phone-media");
  await expect(await options(page, testInfo)).toHaveText(["Photos and videos", "Camera", "File"]);

  await open(page);
  await expect(await options(page, testInfo)).toHaveText(["File"]);
});

test("photos, a video and a PDF from the panel go into the tray and are sent (Windows and Linux)", async ({ page }, testInfo) => {
  await open(page, "&dialog&computer=windows");
  await choose(page, testInfo, "photosAndVideos");
  await expect(tiles(page)).toHaveCount(2);
  await choose(page, testInfo, "files");
  await expect(tiles(page)).toHaveCount(3);
  await expect(page.getByTestId("attach-staging")).toHaveCount(0);
  await expect(tiles(page).nth(0)).toHaveAttribute("data-kind", "image");
  await expect(tiles(page).nth(1)).toHaveAttribute("data-kind", "video");
  await expect(tiles(page).nth(2)).toContainText("Plan.pdf");

  // The panel was opened through the back end, filtered by entry; the page named handles, never a path.
  const opened = await page.evaluate(() => window.fake.calls("chooseAttachmentFiles"));
  expect(opened).toEqual([
    ["photosAndVideos", "Photos and videos"],
    ["files", "Files"],
  ]);
  const sources = await page.evaluate(() => window.fake.calls("stageDraftAttachment").map(([, , request]) => request.source));
  expect(sources).toEqual([
    { type: "chosen", handle: "chosen-1" },
    { type: "chosen", handle: "chosen-2" },
    { type: "chosen", handle: "chosen-3" },
  ]);
  await shot(page, "tray", testInfo);

  await page.getByTestId("composer-text").fill("The harbour, the ferry and the plan");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("attach-tray")).toHaveCount(0);
  const last = page.getByTestId("bubble").last();
  await expect(last).toContainText("The harbour, the ferry and the plan");
  await expect(last.getByTestId("bubble-media")).toHaveText("📎 3");
  await shot(page, "sent", testInfo);
});

test("on a Mac, Photos and Videos opens the Photos picker; a photo and a video go into the tray and are sent", async ({
  page,
}, testInfo) => {
  await open(page, "&dialog");
  await expect(await options(page, testInfo)).toHaveText(["Photos and videos", "File"]);
  await shot(page, "menu", testInfo, 1078);
  await page.keyboard.press("Escape");

  // The picker copies what was chosen after it closes, which takes a while for a video: a tile for each shows at once.
  await page.evaluate(() => {
    if (window.fake.photosPicker) window.fake.photosPicker.copyMs = 3000;
  });
  await choose(page, testInfo, "photosAndVideos");
  const loading = page.getByTestId("attach-staging");
  await expect(loading).toHaveCount(2);
  await expect(loading.nth(0)).toHaveAttribute("data-kind", "image");
  await expect(loading.nth(0)).toContainText("Adding photo…");
  await expect(loading.nth(1)).toHaveAttribute("data-kind", "video");
  await expect(loading.nth(1)).toContainText("Adding video…");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await shot(page, "loading", testInfo, 1078);
  // Meanwhile the picker does not open again: one pick, one tile each.
  await choose(page, testInfo, "photosAndVideos");
  await expect(tiles(page)).toHaveCount(2, { timeout: 10_000 });
  await expect(loading).toHaveCount(0);
  expect(await page.evaluate(() => window.fake.calls("pickMedia"))).toHaveLength(1);
  await expect(tiles(page).nth(0)).toHaveAttribute("data-kind", "image");
  await expect(tiles(page).nth(1)).toHaveAttribute("data-kind", "video");
  // The Photos picker, not the open panel, for the room the message has (10 attachments); the files went in by handles.
  expect(await page.evaluate(() => window.fake.calls("pickMedia"))).toEqual([[10]]);
  expect(await page.evaluate(() => window.fake.calls("chooseAttachmentFiles"))).toEqual([]);
  const sources = await page.evaluate(() => window.fake.calls("stageDraftAttachment").map(([, , request]) => request.source));
  expect(sources).toEqual([
    { type: "picked", handle: "picked-1" },
    { type: "picked", handle: "picked-2" },
  ]);

  // Files keeps the open panel.
  await choose(page, testInfo, "files");
  await expect(tiles(page)).toHaveCount(3);
  expect(await page.evaluate(() => window.fake.calls("chooseAttachmentFiles"))).toEqual([["files", "Files"]]);
  await shot(page, "tray", testInfo, 1078);

  await page.getByTestId("composer-text").fill("The harbour and the ferry");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("attach-tray")).toHaveCount(0);
  const last = page.getByTestId("bubble").last();
  await expect(last).toContainText("The harbour and the ferry");
  await expect(last.getByTestId("bubble-media")).toHaveText("📎 3");
  await shot(page, "sent", testInfo, 1078);
});
