// SPDX-License-Identifier: AGPL-3.0-only
// #466: a picture this device has no key for says so on its blur, and one whose download failed offers to try again.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/466/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/media/index.html?offline");
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
});

/** The first message's picture. */
async function firstPicture(page: Page) {
  const row = page.locator("[data-message-id]").filter({ has: page.getByTestId("media") }).first();
  const photo = row.getByTestId("media-tile");
  await photo.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(photo).toHaveAttribute("data-state", "tap");
  return photo;
}

async function setFirst(page: Page, status: Record<string, unknown>) {
  await page.evaluate((changed) => {
    const [id = ""] = window.media;
    window.fake.setAttachment(window.group, { messageIdHex: id, sourceMessageIdHex: id, attachmentIndex: 0 }, changed);
  }, status);
}

test("a picture sent before this device was linked, with no key", async ({ page }, testInfo) => {
  const photo = await firstPicture(page);
  await setFirst(page, { state: "retryScheduled", attempt: 0, keyUnavailable: true });
  await photo.click();
  await expect(photo).toHaveAttribute("data-state", "noKey");
  await expect(photo.getByTestId("media-no-key")).toHaveText("Can't open this photo on this device");
  await expect(photo).toHaveAccessibleName("Image, Can't open this photo on this device");
  await expect(photo.getByTestId("thumbhash")).toBeVisible();
  // The note stays inside the picture.
  const [note, tile] = await Promise.all([photo.getByTestId("media-no-key").boundingBox(), photo.boundingBox()]);
  expect(note && tile && note.x >= tile.x && note.x + note.width <= tile.x + tile.width).toBe(true);
  await shot(page, "no-key", testInfo);
});

test("a picture whose download failed offers to try again", async ({ page }, testInfo) => {
  const photo = await firstPicture(page);
  await page.evaluate(() => window.fake.holdDownloads(true));
  await photo.click();
  await expect(photo).toHaveAttribute("data-state", "loading");
  await setFirst(page, { state: "failed", attempt: 1 });
  await expect(photo).toHaveAttribute("data-state", "failed");
  await expect(photo.getByTestId("media-try-again")).toHaveText("Try again");
  await shot(page, "try-again", testInfo);
  await page.evaluate(() => window.fake.holdDownloads(false));
  await photo.click();
  await expect(page.getByTestId("viewer")).toBeVisible();
});
