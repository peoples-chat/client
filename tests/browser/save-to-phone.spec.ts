// SPDX-License-Identifier: AGPL-3.0-only
// The media viewer's Save to phone into the photo library (#1063), over the fake, at both widths, light and dark. A phone
// (`?phone`) at phone width, a computer at desktop width, where Save is unchanged.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1063/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const isPhone = ({ project }: TestInfo) => project.name.startsWith("phone");

/** Opens the first picture of the chat in the viewer. */
async function view(page: Page, address: string) {
  await page.goto(`/tests/browser/media/index.html${address}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("media-file").last()).toBeAttached();
  const tile = page
    .locator("[data-message-id]")
    .filter({ has: page.locator("[data-testid=media]") })
    .first()
    .getByTestId("media-tile");
  await tile.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await tile.click();
  const viewer = page.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-image")).toHaveAttribute("data-loaded", "true");
  const save = viewer.getByTestId("viewer-save");
  await expect(save).toBeEnabled();
  return { viewer, save };
}

/** How many times the page called a command of the fake. */
const calls = (page: Page, command: string) => page.evaluate((name) => window.fake.calls(name as never).length, command);

test("Save to phone puts the picture into the photo library and says so (#1063)", async ({ page }, testInfo) => {
  if (!isPhone(testInfo)) {
    // A computer saves into a folder, as before.
    const { save } = await view(page, "");
    await expect(save).toHaveAccessibleName("Save");
    await shot(page, "viewer-save", testInfo);
    return;
  }
  const { viewer, save } = await view(page, "?phone");
  await expect(save).toHaveAccessibleName("Save to phone");
  await save.click();
  await expect(page.getByText("Saved to Photos")).toBeVisible();
  expect(await calls(page, "saveToPhotos")).toBe(1);
  expect(await calls(page, "shareOut")).toBe(0);
  await expect(viewer).toBeVisible();
  await shot(page, "viewer-saved-to-photos", testInfo);
});

test("on Android it is the gallery (#1063)", async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), "phones only");
  const { save } = await view(page, "?phone=android");
  await save.click();
  await expect(page.getByText("Saved to gallery")).toBeVisible();
  await shot(page, "viewer-saved-to-gallery", testInfo);
});

test("a refused photo library goes to the share sheet instead (#1063)", async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), "phones only");
  const { save } = await view(page, "?phone&save=denied");
  await save.click();
  await expect.poll(() => calls(page, "shareOut")).toBe(1);
  expect(await calls(page, "saveToPhotos")).toBe(1);
  await expect(page.getByText("Saved to Photos")).toHaveCount(0);
});

test("a library that did not take it says so (#1063)", async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), "phones only");
  const { save } = await view(page, "?phone&save=failed");
  await save.click();
  await expect(page.getByText("Couldn't save media.")).toBeVisible();
  expect(await calls(page, "shareOut")).toBe(0);
  await shot(page, "viewer-save-failed", testInfo);
});
