// SPDX-License-Identifier: AGPL-3.0-only
// A film filmed upright, as the app now sends it (#961): with its size, it is laid out tall, as White Noise lays it out;
// without, as before, it is a square until it plays. Over the fake, at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/961/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const rows = (page: Page) =>
  page.locator("[data-message-id]").filter({ has: page.locator("[data-testid=media], [data-testid=remote-gif]") });

test("a film sent with its size is laid out in its shape; one without is a square", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/media/index.html?upright");
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
  const sent = rows(page).last().getByTestId("media-tile");
  await sent.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(sent).toBeInViewport({ ratio: 1 });
  const count = await rows(page).count();
  const before = rows(page).nth(count - 2).getByTestId("media-tile");
  await expect(sent).toHaveAttribute("data-kind", "video");
  await expect(before).toHaveAttribute("data-kind", "video");

  const own = await sent.boundingBox();
  const square = await before.boundingBox();
  expect(own && square).toBeTruthy();
  if (!own || !square) return;
  // 720 by 1280: taller than wide, though at least 192 px wide, as displaySize keeps it.
  expect(own.height).toBeGreaterThan(own.width * 1.2);
  expect(Math.abs(square.width - square.height)).toBeLessThan(2);
  await shot(page, "upright-video", testInfo);
});
