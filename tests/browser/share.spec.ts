// SPDX-License-Identifier: AGPL-3.0-only
// Sharing out and the photo picker on a phone (#258), over the fake (`?phone`), at both widths, light and dark. The media
// and attach pages are those of #237 and #236.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/258/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function openMedia(page: Page, search = "phone") {
  await page.goto(`/tests/browser/media/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
}

const row = (page: Page, index: number) =>
  page.locator(`[data-message-id]`).filter({ has: page.locator("[data-testid=media], [data-testid=remote-gif]") }).nth(index);

async function into(locator: Locator) {
  await locator.evaluate((element) => element.scrollIntoView({ block: "center" }));
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

/** What went to the share sheet. */
const shared = (page: Page) => page.evaluate(() => window.fake.calls("shareOut").map(([request]) => request));

test("the viewer's Save to phone, with the photo library refused, shares the picture that is shown, and releases its copy", async ({
  page,
}, testInfo) => {
  // Save to phone goes into the photo library (#1063, save-to-phone.spec.ts); refused, it goes to the share sheet.
  await openMedia(page, "phone&save=denied");
  const photo = row(page, 0).getByTestId("media-tile");
  await into(photo);
  await photo.click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  // The phone keeps it through its share sheet (#989): there is no Share of its own.
  await expect(viewer.getByTestId("viewer-share")).toHaveCount(0);
  const share = viewer.getByTestId("viewer-save");
  await expect(share).toBeEnabled();
  await expect(share).toHaveAccessibleName("Save to phone");
  await fits(page);
  await shot(page, "viewer-share", testInfo);

  await share.click();
  await expect.poll(() => shared(page)).toHaveLength(1);
  const [request] = await shared(page);
  // The copy goes by the lease the back end lent; the page names no path, and the back end shares nothing else (#934).
  expect(request?.leases).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
  expect(Object.keys(request ?? {}).sort()).toEqual(["leases", "text", "title"]);
  expect(await page.evaluate(() => window.fake.calls("openAttachmentHandoff").length)).toBe(1);
  expect(request?.title).toBe("Share");
  // The library was asked first, for the same copy.
  expect(await page.evaluate(() => window.fake.calls("saveToPhotos"))).toEqual([request?.leases]);
  await expect.poll(() => page.evaluate(() => window.fake.calls("releaseAttachmentHandoff").length)).toBe(1);
  await expect(viewer.getByTestId("viewer-save")).toBeVisible();
});

test("a computer has no Share in the viewer, and saves", async ({ page }) => {
  await openMedia(page, "");
  const photo = row(page, 0).getByTestId("media-tile");
  await into(photo);
  await photo.click();
  await expect(page.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  await expect(page.getByTestId("viewer-save")).toHaveAccessibleName("Save");
  await expect(page.getByTestId("viewer-share")).toHaveCount(0);
});

test("a file is shared: from its preview, and directly when the app cannot show it", async ({ page }, testInfo) => {
  await openMedia(page);
  const files = row(page, 6).getByTestId("media-file");
  await into(files.first());
  await files.first().click();
  const sheet = page.getByRole("dialog", { name: "shopping.txt" });
  await expect(sheet).toContainText("Bread");
  await expect(sheet.getByTestId("document-save")).toHaveCount(0);
  await expect(sheet.getByTestId("document-share")).toHaveText("Share");
  await fits(page);
  await shot(page, "document-share", testInfo);
  await sheet.getByTestId("document-share").click();
  await expect.poll(() => shared(page)).toHaveLength(1);
  expect((await shared(page))[0]?.leases).toHaveLength(1);
  await sheet.getByTestId("document-done").click();

  // A PDF goes to the share sheet, as White Noise hands what it cannot show.
  await files.nth(2).click();
  await expect.poll(() => shared(page)).toHaveLength(2);
  const [first, second] = await shared(page);
  expect(second?.leases).toHaveLength(1);
  expect(second?.leases[0]).not.toBe(first?.leases[0]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fake.calls("releaseAttachmentHandoff").length)).toBe(2);
});

/** The chat of that title, in the "Share to" sheet. */
const destination = (page: Page, title: string) => page.getByTestId("share-to").getByRole("button", { name: title });

test("Android: what another app shared goes to the chat the user chooses, into its composer", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/share/index.html?phone=android");
  const sheet = page.getByTestId("share-to");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Share to" })).toBeVisible();
  await expect(destination(page, "Weekend trip")).toBeVisible();
  await expect(destination(page, "Book club")).toBeVisible();
  // An invitation cannot take a message.
  await expect(destination(page, "Choir")).toHaveCount(0);
  await fits(page);
  await shot(page, "share-to", testInfo);

  // Search narrows the chats.
  await sheet.getByRole("searchbox").fill("book");
  await expect(destination(page, "Book club")).toBeVisible();
  await expect(destination(page, "Weekend trip")).toHaveCount(0);
  await shot(page, "share-to-search", testInfo);
  await destination(page, "Book club").click();

  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("composer-text")).toHaveValue("Look at this place https://example.com/cabin");
  await expect(page.getByTestId("attach-tile")).toHaveCount(2);
  await expect
    .poll(() => page.evaluate(() => window.backend.calls("stageDraftAttachment").map(([, , request]) => request.source)))
    .toEqual([
      { type: "picked", handle: "picked-in-1" },
      { type: "picked", handle: "picked-in-2" },
    ]);
  // Both were taken: the handles are the ones the back end gave (#934).
  await expect(page.getByTestId("attach-rejected")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.share.released.length)).toBe(2);
  await fits(page);
  await shot(page, "shared-into-chat", testInfo);
});

test("Android: a share that is dismissed is dropped, and what could not be read is said", async ({ page }) => {
  await page.goto("/tests/browser/share/index.html?phone=android&unreadable");
  const sheet = page.getByTestId("share-to");
  await expect(sheet).toBeVisible();
  await expect(page.getByText("Couldn't read this file. Select it again.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.share.released.sort())).toEqual(["picked-in-1", "picked-in-2"]);
  expect(await page.evaluate(() => window.backend.calls("stageDraftAttachment").length)).toBe(0);
});

test("Android: a shared text alone goes into the composer", async ({ page }) => {
  await page.goto("/tests/browser/share/index.html?phone=android&shared=text");
  await destination(page, "Weekend trip").click();
  await expect(page.getByTestId("composer-text")).toHaveValue("Look at this place https://example.com/cabin");
  await expect(page.getByTestId("attach-tile")).toHaveCount(0);
});

test("Photos and Videos opens the phone's picker, and what it gives goes into the draft by its handle", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.goto("/tests/browser/attach/index.html?chat=Weekend%20trip&phone&phone-media");
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
  await page.getByRole("button", { name: "Add attachment" }).click();
  if (testInfo.project.name.startsWith("desktop")) await page.getByRole("menuitem", { name: "Photos and videos" }).click();
  else await page.getByTestId("attach-option-photosAndVideos").click();

  const tiles = page.getByTestId("attach-tile");
  await expect(tiles).toHaveCount(2);
  await expect(page.getByTestId("attach-rejected")).toHaveCount(0);
  const limits = await page.evaluate(() => window.fake.calls("pickMedia").map(([limit]) => limit));
  expect(limits).toEqual([10]);
  await expect
    .poll(() => page.evaluate(() => window.fake.calls("stageDraftAttachment").map(([, , request]) => request.source)))
    .toEqual([
      { type: "picked", handle: "picked-1" },
      { type: "picked", handle: "picked-2" },
    ]);
  // The fake back end took both: none was refused as a handle it did not give.
  await expect(page.getByTestId("attach-rejected")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fake.calls("releasePickedMedia").length)).toBe(2);
  await fits(page);
  await shot(page, "picked", testInfo);
});
