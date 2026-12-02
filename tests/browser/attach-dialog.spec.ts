// SPDX-License-Identifier: AGPL-3.0-only
// The + of the app on a computer (#969): Photos and Videos and Files open the system's open panel through the back end, and the
// chosen files go into the tray and out with the message. Over the fake (`?dialog`), at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/969/${name}-${project.name}.png` });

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
    await page.getByRole("menuitem", { name: option === "files" ? "Files" : "Photos and Videos" }).click();
  } else {
    await page.getByTestId(`attach-option-${option}`).click();
  }
}

test("the app on a computer offers Photos and Videos and Files; a phone its camera and library; a browser files", async ({ page }, testInfo) => {
  await open(page, "&dialog");
  await expect(await options(page, testInfo)).toHaveText(["Photos and Videos", "Files"]);
  await shot(page, "menu", testInfo);

  await open(page, "&phone-media");
  await expect(await options(page, testInfo)).toHaveText(["Camera", "Photos and Videos", "Files"]);

  await open(page);
  await expect(await options(page, testInfo)).toHaveText(["Files"]);
});

test("photos, a video and a PDF from the panel go into the tray and are sent", async ({ page }, testInfo) => {
  await open(page, "&dialog");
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
    ["photosAndVideos", "Photos and Videos"],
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
