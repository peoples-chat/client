// SPDX-License-Identifier: AGPL-3.0-only
// The media viewer's bottom bar and More menu as 1.5.5 / 5.2.31 draw them (#989), over the fake, at both widths, light and
// dark. A phone (`?phone`) at phone width, a computer at desktop width.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/989/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const isPhone = ({ project }: TestInfo) => project.name.startsWith("phone");

async function open(page: Page, testInfo: TestInfo) {
  await page.goto(`/tests/browser/media/index.html?${isPhone(testInfo) ? "phone" : ""}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
}

const row = (page: Page, index: number) =>
  page.locator(`[data-message-id]`).filter({ has: page.locator("[data-testid=media], [data-testid=remote-gif]") }).nth(index);

async function view(page: Page, tile: Locator) {
  await tile.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await tile.click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  return viewer;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test("the bar has Forward (#1058), Save (Save to phone on a phone) and Delete; More has only Go to message", async ({ page }, testInfo) => {
  await open(page, testInfo);
  const viewer = await view(page, row(page, 0).getByTestId("media-tile"));
  const save = isPhone(testInfo) ? "Save to phone" : "Save";
  const labels = () =>
    viewer.locator(".viewer-actions button[aria-label]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  await expect.poll(labels).toEqual(["Forward", save, "Delete"]);
  await expect(viewer.getByTestId("viewer-save")).toHaveAccessibleName(save);
  await expect(viewer.getByTestId("viewer-delete")).toHaveAccessibleName("Delete");
  await expect(viewer.getByTestId("viewer-share")).toHaveCount(0);
  await fits(page);
  await shot(page, "viewer-bar", testInfo);

  await viewer.getByTestId("viewer-more").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Go to message"]);
  await shot(page, "viewer-more", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await expect(viewer).toBeVisible();
});

test("Delete closes the viewer and opens the message's delete sheet", async ({ page }, testInfo) => {
  await open(page, testInfo);
  // Somebody else's: deleted from this device only.
  const theirs = row(page, 0);
  const id = await theirs.getAttribute("data-message-id");
  const ownId = await row(page, 2).getAttribute("data-message-id");
  const viewer = await view(page, theirs.getByTestId("media-tile"));
  await viewer.getByTestId("viewer-delete").click();
  await expect(viewer).toHaveCount(0);
  const sheet = page.getByTestId("delete-message");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("delete-for-everyone")).toHaveCount(0);
  await expect(sheet.getByTestId("delete-for-me")).toContainText("This removes it from this device only.");
  await fits(page);
  await shot(page, "viewer-delete-sheet", testInfo);
  await sheet.getByTestId("delete-for-me").click();
  await expect(page.locator(`[data-message-id="${id}"]`)).toHaveCount(0);

  // One's own: for everyone, or for me.
  const own = page.locator(`[data-message-id="${ownId}"]`);
  const mine = await view(page, own.getByTestId("media-tile").first());
  await mine.getByTestId("viewer-delete").click();
  await expect(mine).toHaveCount(0);
  await expect(page.getByTestId("delete-for-everyone")).toBeVisible();
  await expect(page.getByTestId("delete-for-me")).toBeVisible();
  await page.getByTestId("delete-cancel").click();
  await expect(page.getByTestId("delete-message")).toHaveCount(0);
});
