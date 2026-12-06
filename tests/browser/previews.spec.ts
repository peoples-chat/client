// SPDX-License-Identifier: AGPL-3.0-only
// Link preview and Nostr event cards, and their switch, over the fake back end, at both widths, light and dark (#916).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/916/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The picture of `slow-picture` never comes.
  await page.route("**/fake-pictures/slow.png", () => {});
});

async function open(page: Page, search: string) {
  await page.goto(`/tests/browser/previews/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("message-body").first()).toBeVisible();
}

/** Nothing is wider than the screen, and no card than its bubble. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".preview-card")].filter((card) => {
      const bubble = card.closest("[data-testid=bubble]")?.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return bubble && (box.right > bubble.right + 1 || box.left < bubble.left - 1);
    }).length,
  );
  expect(wide).toBe(0);
}

const scrollTo = (page: Page, testId: string, at = 0) =>
  page.getByTestId(testId).nth(at).evaluate((element) => element.scrollIntoView({ block: "center" }));

test("cards for a page, a page without a picture, a note, an article and another event", async ({ page }, testInfo) => {
  await open(page, "previews&set=cards");
  await expect(page.getByTestId("link-preview")).toHaveCount(2);
  await expect(page.getByTestId("nostr-card")).toHaveCount(3);
  await expect(page.getByTestId("preview-image").first()).toHaveAttribute("data-state", "loaded");
  await expect(page.getByTestId("link-preview-title").first()).toHaveText("The quiet web: why small chats are coming back");
  await expect(page.locator("[data-testid=nostr-card][data-kind=note]")).toContainText("Just shipped encrypted group chats");
  await expect(page.locator("[data-testid=nostr-card][data-kind=other]")).toContainText("Nostr event");
  await fits(page);
  await scrollTo(page, "link-preview");
  await shot(page, "cards-links", testInfo);
  await scrollTo(page, "nostr-card", 2);
  await shot(page, "cards-nostr", testInfo);
});

test("with previews off there is no card and nothing is fetched", async ({ page }, testInfo) => {
  await open(page, "set=cards");
  await expect(page.getByText("Have you seen this?")).toBeVisible();
  await expect(page.getByTestId("link-preview")).toHaveCount(0);
  await expect(page.getByTestId("nostr-card")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { fake: { calls(name: string): unknown[] } }).fake.calls("linkPreview"))).toEqual([]);
  await shot(page, "off", testInfo);
});

test("while a page loads the message is plain text; a picture on its way keeps its place", async ({ page }, testInfo) => {
  await open(page, "previews&set=cards&hold=linkPreview");
  await expect(page.getByTestId("nostr-card")).toHaveCount(3);
  await expect(page.getByTestId("link-preview")).toHaveCount(0);
  await scrollTo(page, "message-body");
  await shot(page, "loading-page", testInfo);

  await open(page, "previews&set=slow");
  const slot = page.getByTestId("preview-image");
  await expect(slot).toHaveAttribute("data-state", "loading");
  expect((await slot.boundingBox())?.height ?? 0).toBeGreaterThan(50);
  await fits(page);
  await shot(page, "loading-picture", testInfo);
});

test("a page that fails, one with nothing to show and a missing event have no card; a failed picture goes", async ({ page }, testInfo) => {
  await open(page, "previews&set=plain");
  await expect(page.getByText("Down for me:")).toBeVisible();
  // Only the page whose picture fails has a card, without the picture.
  await expect(page.getByTestId("link-preview")).toHaveCount(1);
  await expect(page.getByTestId("link-preview-title")).toHaveText("A page whose picture does not load");
  await expect(page.getByTestId("preview-image")).toHaveCount(0);
  await expect(page.getByTestId("nostr-card")).toHaveCount(0);
  await fits(page);
  await shot(page, "failed-and-empty", testInfo);
});

test("a card opens from the keyboard after the same question as a link", async ({ page }, testInfo) => {
  await open(page, "previews&set=cards");
  const card = page.getByRole("link", { name: /The quiet web/ });
  await card.focus();
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  const sheet = page.getByTestId("link-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("link-url")).toHaveText("https://news.example.com/2026/03/the-quiet-web");
  await shot(page, "confirm", testInfo);
  await sheet.getByTestId("open-link").click();
  expect(await page.evaluate(() => window.pressed)).toEqual(["external https://news.example.com/2026/03/the-quiet-web"]);
});

test("the switch is under Chats in Chats and storage (m-storage), off at first, on every device", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-more").click();
  await page.getByTestId("settings-storage").click();
  const toggle = page.getByTestId("storage-chats").getByTestId("link-previews");
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Show Link Previews")).toBeVisible();
  await fits(page);
  await shot(page, "setting-off", testInfo);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await shot(page, "setting-on", testInfo);
});
