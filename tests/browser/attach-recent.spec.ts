// SPDX-License-Identifier: AGPL-3.0-only
// The attach sheet's strip of recent photos (#1062, board 1.5.4, m-attach), which White Noise has not: on a phone the newest 20
// photos and videos above the options, read when the drawer opens (the system asks for the library then, once); a press adds
// one to the tray. With limited access only what the user chose; refused, no strip. A computer's menu has none. Over the fake
// (`?phone`), at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1062/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/attach/index.html?chat=Weekend%20trip&phone&phone-media&others${search}`);
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const strip = (page: Page) => page.getByTestId("attach-recent");
const asked = (page: Page) => page.evaluate(() => window.fake.calls("recentMedia").length);

/** The strip is one row inside the sheet, and the options stay under it, one under the other. */
async function fits(page: Page) {
  const [sheet, row] = await Promise.all([
    page.getByTestId("attach-sheet").boundingBox(),
    strip(page).boundingBox(),
  ]);
  expect(row && sheet && row.x >= sheet.x && row.x + row.width <= sheet.x + sheet.width + 0.5).toBe(true);
  const options = await page
    .getByTestId("attach-sheet")
    .locator(".attach-option")
    .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(options).toEqual([...new Set(options)].sort((a, b) => a - b));
  expect(Math.min(...options)).toBeGreaterThan((row?.y ?? 0) + (row?.height ?? 0) - 1);
}

test("the drawer shows the newest 20 photos and videos; a press adds one to the tray", async ({ page }, testInfo) => {
  await open(page);
  // Nothing is read, and nothing asked, before the strip is shown.
  expect(await asked(page)).toBe(0);
  await page.getByRole("button", { name: "Add attachment" }).click();
  if (isDesktop(testInfo)) {
    // A computer's menu has no strip, and its library is never read.
    await expect(page.getByRole("menu", { name: "Add attachment" })).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    expect(await asked(page)).toBe(0);
    await shot(page, "menu", testInfo);
    return;
  }
  await expect(strip(page).getByRole("button")).toHaveCount(20);
  await expect(strip(page)).toHaveAccessibleName("Recent photos");
  await expect(page.getByTestId("attach-recent-0")).toHaveAccessibleName("Recent photo");
  await expect(page.getByTestId("attach-recent-2")).toHaveAccessibleName("Recent video, 0:10");
  await expect(page.getByTestId("attach-recent-2")).toHaveText("0:10");
  expect(await asked(page)).toBe(1);
  await fits(page);
  // The row scrolls sideways to the twentieth.
  await page.getByTestId("attach-recent-19").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("attach-recent-19")).toBeInViewport();
  await page.getByTestId("attach-recent-0").scrollIntoViewIfNeeded();
  await shot(page, "drawer", testInfo);

  await page.getByTestId("attach-recent-2").click();
  await expect(page.getByTestId("attach-sheet")).toHaveCount(0);
  await expect(page.getByTestId("attach-tile")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.fake.calls("stageDraftAttachment").map(([, , request]) => request.fileName)))
    .toEqual(["IMG_2398.mov"]);
  await expect.poll(() => page.evaluate(() => window.fake.calls("releasePickedMedia").length)).toBe(1);
  await shot(page, "added", testInfo);

  // Each opening reads the library again.
  await page.getByRole("button", { name: "Add attachment" }).click();
  await expect(strip(page).getByRole("button")).toHaveCount(20);
  expect(await asked(page)).toBe(2);
});

test("with limited access the strip shows only the photos the user chose", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a computer shows no strip");
  await open(page, "&photos=limited");
  await page.getByRole("button", { name: "Add attachment" }).click();
  await expect(strip(page).getByRole("button")).toHaveCount(6);
  await fits(page);
  await shot(page, "limited", testInfo);
});

test("refused, the drawer has no strip and its options stay", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "a computer shows no strip");
  await open(page, "&photos=denied");
  await page.getByRole("button", { name: "Add attachment" }).click();
  await expect(page.getByTestId("attach-sheet").locator(".attach-option")).toHaveText([
    "Photos and videos",
    "Camera",
    "File",
    "Ask everyone something",
  ]);
  await expect.poll(() => asked(page)).toBe(1);
  await expect(strip(page)).toHaveCount(0);
  await shot(page, "denied", testInfo);
});
