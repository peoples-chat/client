// SPDX-License-Identifier: AGPL-3.0-only
// What leaves the app or comes into it from outside (#950): a link, a GIF at GIPHY, a dropped file. Over the fake, at both
// widths, light and dark; the app's own paths are tested in Message.test.tsx, media.test.tsx and src-tauri/.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/950/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
});

test("a link asks first, then opens outside the app", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/messages/index.html?set=markdown");
  await page.getByTestId("open-chat").click();
  await page.getByRole("link", { name: "the plan" }).click();
  await expect(page.getByTestId("link-url")).toHaveText("https://example.com/plan");
  await expect(page.getByTestId("open-link")).toBeVisible();
  await shot(page, "link", testInfo);
  await page.getByTestId("open-link").click();
  expect(await page.evaluate(() => window.pressed)).toEqual(["external https://example.com/plan"]);
});

test("a GIF at GIPHY loads when it is asked for", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/media/index.html");
  await page.getByTestId("open-chat").click();
  const gif = page.getByTestId("remote-gif");
  await gif.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await gif.getByTestId("load-gif").click();
  await expect(gif.getByTestId("remote-gif-playing")).toBeVisible();
  await shot(page, "giphy-loaded", testInfo);
});

test("a file dropped on the conversation is attached", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/attach/index.html?chat=Weekend%20trip");
  await page.getByTestId("chat-Weekend trip").click();
  await expect(page.getByTestId("bubble").first()).toBeAttached();
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["%PDF-1.4"], "Dropped.pdf", { type: "application/pdf" }));
    return transfer;
  });
  const target = page.getByTestId("drop-target");
  await target.dispatchEvent("dragenter", { dataTransfer: data });
  await target.dispatchEvent("dragover", { dataTransfer: data });
  await expect(page.getByTestId("attach-drop")).toBeVisible();
  await shot(page, "drop", testInfo);
  await target.dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByTestId("attach-tile")).toContainText("Dropped.pdf");
  await shot(page, "dropped", testInfo);
});
