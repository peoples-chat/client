// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/237/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/media/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
}

/** The row of the n-th message the page added. */
const row = (page: Page, index: number) =>
  page.locator(`[data-message-id]`).filter({ has: page.locator("[data-testid=media], [data-testid=remote-gif]") }).nth(index);

const tiles = (scope: Page | Locator) => scope.getByTestId("media-tile");

async function into(locator: Locator) {
  await locator.evaluate((element) => element.scrollIntoView({ block: "center" }));
}

/** Nothing is wider than the screen, and nothing but the timeline scrolls. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test("pictures, albums, films, GIFs and files in bubbles", async ({ page }, testInfo) => {
  await open(page);
  const photo = tiles(row(page, 0));
  await into(photo);
  await expect(photo).toHaveAttribute("data-state", "ready");
  await expect(photo).toHaveAccessibleName("Image");
  const album = row(page, 1);
  await into(album);
  await expect(tiles(album)).toHaveCount(5);
  await expect(tiles(album).last()).toHaveText("+2");
  await expect(tiles(album).last()).toHaveAccessibleName("Image, 2 more");
  await fits(page);
  await shot(page, "album", testInfo);

  const mixed = row(page, 2);
  await into(mixed);
  await expect(tiles(mixed)).toHaveCount(3);
  await expect(tiles(mixed).nth(1)).toHaveAttribute("data-kind", "video");
  await shot(page, "album-own", testInfo);

  const files = row(page, 6);
  await into(files);
  // The sound is a voice message's player (#238), as White Noise draws every sound.
  await expect(files.getByTestId("media-file")).toHaveCount(3);
  await expect(files.getByTestId("voice-message")).toHaveCount(1);
  await expect(files.getByTestId("media-file").first()).toContainText("shopping.txt");
  await expect(files.getByTestId("media-file").first()).toContainText("TXT • 48 kB");
  await expect(files.getByTestId("media-file").nth(1)).toContainText("Ella Stone");
  await expect(row(page, 7).getByTestId("media-rejected")).toHaveText(["Unsupported attachment.", "Attachment couldn’t be read"]);
  await shot(page, "files", testInfo);
});

test("an attached GIF plays, and a press plays it again", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  const gif = tiles(row(page, 4));
  await into(gif);
  await expect(gif.getByTestId("gif-playing")).toBeVisible();
  await expect(gif).toContainText("GIF");
  await expect(gif).toHaveAccessibleName("GIF, Play again");
  await shot(page, "gif", testInfo);
  await gif.click();
  await expect(gif.getByTestId("gif-playing")).toBeVisible();
  await expect(page.getByTestId("viewer")).toHaveCount(0);
});

test("a GIF the core does not let play stands still", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page, "refuse=attachedGifPlays");
  const gif = tiles(row(page, 4));
  await into(gif);
  await expect(gif.getByTestId("gif-still")).toBeVisible();
  await expect(gif).toHaveAttribute("data-state", "ready");
  await expect(gif.getByTestId("gif-playing")).toHaveCount(0);
});

test("without motion a GIF stands still", async ({ page }) => {
  await open(page);
  const gif = tiles(row(page, 4));
  await into(gif);
  await expect(gif.getByTestId("gif-still")).toBeVisible();
  await expect(gif.getByTestId("gif-playing")).toHaveCount(0);
});

test("a GIF at GIPHY loads only when it is asked for", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  const gif = page.getByTestId("remote-gif");
  await into(gif);
  await expect(gif).toHaveAccessibleName("GIF via GIPHY");
  await expect(gif).toContainText("via GIPHY · Ana");
  await expect(gif.getByTestId("load-gif")).toHaveText("Load GIF");
  expect(await page.evaluate(() => document.body.textContent?.includes("media.giphy.com"))).toBe(false);
  await shot(page, "giphy-waiting", testInfo);
  await gif.getByTestId("load-gif").click();
  await expect(gif.getByTestId("remote-gif-playing")).toBeVisible();
  await shot(page, "giphy-loaded", testInfo);
});

test("a picture that is not downloaded by itself is downloaded with a press", async ({ page }, testInfo) => {
  await open(page, "offline");
  const photo = tiles(row(page, 0));
  await into(photo);
  await expect(photo).toHaveAttribute("data-state", "tap");
  await expect(photo).toHaveAccessibleName("Image, Tap to download");
  await expect(photo.getByTestId("media-download")).toBeVisible();
  await shot(page, "tap-to-download", testInfo);
  await photo.click();
  await expect(photo).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("viewer")).toHaveCount(0);
});

test("a picture that is downloaded, and one whose download failed", async ({ page }, testInfo) => {
  await open(page, "offline");
  const photo = tiles(row(page, 0));
  await into(photo);
  await page.evaluate(() => window.fake.holdDownloads(true));
  await photo.click();
  await expect(photo).toHaveAttribute("data-state", "loading");
  await shot(page, "downloading", testInfo);
  await page.evaluate(() => {
    const [id = ""] = window.media;
    window.fake.setAttachment(window.group, { messageIdHex: id, sourceMessageIdHex: id, attachmentIndex: 0 }, { state: "failed" });
  });
  await expect(photo).toHaveAttribute("data-state", "failed");
  await expect(photo).toContainText("Try again");
  await shot(page, "download-failed", testInfo);
  await page.evaluate(() => window.fake.holdDownloads(false));
  await photo.click();
  await expect(page.getByTestId("viewer")).toBeVisible();
  const asked = await page.evaluate(() => window.fake.calls("downloadAttachmentAgain").length);
  expect(asked).toBe(1);
});

test("the viewer: open, page, zoom, save and close", async ({ page }, testInfo) => {
  await open(page);
  const photo = tiles(row(page, 0));
  await into(photo);
  await photo.click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("viewer-title")).toHaveText("Ben");
  await expect(viewer.getByTestId("viewer-time")).toContainText("at");
  await expect(viewer.getByTestId("viewer-caption")).toHaveText("The mast is finally up.");
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  await expect(viewer.getByTestId("viewer-save")).toBeEnabled();
  await fits(page);
  await shot(page, "viewer", testInfo);

  // The keyboard: the next ones are the album's.
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-page")).toHaveText(/^2 of /);
  await expect(viewer.getByTestId("viewer-caption")).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByTestId("viewer-page")).toHaveText(/^1 of /);

  // Larger, and back.
  const image = viewer.getByTestId("viewer-image");
  await page.keyboard.press("+");
  await expect(image).toHaveAttribute("data-scale", "2");
  await expect(viewer.getByTestId("zoom-stage")).toHaveAttribute("data-zoomed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-page")).toHaveText(/^1 of /);
  await shot(page, "viewer-zoomed", testInfo);
  await image.evaluate((element) => element.parentElement?.dispatchEvent(new WheelEvent("wheel", { deltaY: 400, bubbles: true, cancelable: true })));
  await page.keyboard.press("-");
  await page.keyboard.press("-");
  await expect(image).toHaveAttribute("data-scale", "1");

  // A double press zooms; a press takes the bars away.
  const stage = viewer.getByTestId("zoom-stage");
  await stage.dblclick();
  await expect(stage).toHaveAttribute("data-zoomed", "true");
  await stage.dblclick();
  await expect(stage).toHaveAttribute("data-zoomed", "false");
  await stage.click();
  await expect(viewer.locator(".viewer-bare")).toHaveCount(1);
  await stage.click();
  await expect(viewer.locator(".viewer-bare")).toHaveCount(0);

  const download = page.waitForEvent("download");
  await viewer.getByTestId("viewer-save").click();
  expect((await download).suggestedFilename()).toBe("mast.jpg");

  await viewer.getByTestId("viewer-more").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Go to message"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(photo).toBeFocused();
});

test("a film plays in the viewer", async ({ page }, testInfo) => {
  await open(page);
  const film = tiles(row(page, 3));
  await into(film);
  await expect(film).toHaveAttribute("data-kind", "video");
  await expect(film.getByTestId("media-poster")).toBeAttached();
  await shot(page, "video-tile", testInfo);
  await film.click();
  const video = page.getByTestId("viewer-video");
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0);
  await shot(page, "viewer-video", testInfo);
});

test("the viewer while it loads, and when it cannot show a picture", async ({ page }, testInfo) => {
  await open(page, "offline");
  await page.evaluate(() => window.fake.holdDownloads(true));
  const album = row(page, 1);
  await into(album);
  // The first press downloads a picture that waits for one; the next opens it. Pressed before the tile knows that it waits,
  // the press would download and open it at once.
  await expect(tiles(album).first()).toHaveAttribute("data-state", "tap");
  await tiles(album).first().click();
  await expect(tiles(album).first()).toHaveAttribute("data-state", "loading");
  await page.evaluate(() => window.fake.holdDownloads(false));
  await expect(tiles(album).first()).toHaveAttribute("data-state", "ready");
  await tiles(album).first().click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer).toBeVisible();
  // One that is paged to is not downloaded without a press, when the app may not.
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-download")).toHaveText("Tap to download");
  await expect(viewer.getByTestId("viewer-save")).toBeDisabled();
  await shot(page, "viewer-tap-to-download", testInfo);
  await page.evaluate(() => window.fake.holdDownloads(true));
  await viewer.getByTestId("viewer-download").click();
  await expect(viewer.getByTestId("viewer-loading")).toBeVisible();
  await shot(page, "viewer-loading", testInfo);
  await page.evaluate(() => window.fake.holdDownloads(false));
  await expect(viewer.getByTestId("viewer-image")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/tests/browser/media/index.html?blank");
  await page.getByTestId("open-chat").click();
  const broken = tiles(row(page, 0));
  await into(broken);
  await broken.click();
  await expect(broken).toHaveAttribute("data-state", "failed");
  await shot(page, "picture-broken", testInfo);
});

test("a press in the frame after a picture broke by itself is not lost", async ({ page }) => {
  // Pressed as soon as the tile says so, before React's effects after that commit have run.
  await page.addInitScript(() => {
    new MutationObserver((records) => {
      for (const { target } of records) {
        if (!(target instanceof HTMLElement) || target.dataset.testid !== "media-tile") continue;
        if (target.dataset.state !== "tap" || target.dataset.pressed) continue;
        target.dataset.pressed = "true";
        target.click();
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
  });
  await page.goto("/tests/browser/media/index.html?blank");
  await page.getByTestId("open-chat").click();
  const broken = tiles(row(page, 0));
  await into(broken);
  await expect(broken).toHaveAttribute("data-pressed", "true");
  await expect(broken).toHaveAttribute("data-state", "failed");
});

test("a text file and a contact are read in the app", async ({ page }, testInfo) => {
  await open(page);
  const files = row(page, 6).getByTestId("media-file");
  await into(files.first());
  await files.first().click();
  const sheet = page.getByRole("dialog", { name: "shopping.txt" });
  await expect(sheet).toContainText("Bread");
  await fits(page);
  await shot(page, "document-text", testInfo);
  await sheet.getByTestId("document-done").click();
  await files.nth(1).click();
  const card = page.getByRole("dialog", { name: "ella.vcf" });
  await expect(card).toContainText("ella@example.com");
  await expect(card).toContainText("+45 12 34 56 78");
  await shot(page, "document-contact", testInfo);
  await page.keyboard.press("Escape");
  // Others are saved.
  const download = page.waitForEvent("download");
  await files.nth(2).click();
  expect((await download).suggestedFilename()).toBe("plan.pdf");
});
