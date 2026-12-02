// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/239/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The picker keeps what was used on this device.
  await page.addInitScript(() => localStorage.clear());
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/emoji/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("custom-emoji-text")).toBeAttached();
}

/** Nothing is wider than the screen, and nothing but the timeline scrolls. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

const stickers = (page: Page) => page.getByTestId("sticker-message");

test("stickers in bubbles load by the rules, and a tap loads the others", async ({ page }, testInfo) => {
  await open(page);
  // From the installed pack, and the user's own: at once.
  await expect(stickers(page).nth(0).getByTestId("sticker-picture")).toBeVisible();
  await expect(stickers(page).nth(0).getByTestId("sticker-picture")).toHaveAccessibleName("😹 Sticker");
  await expect(stickers(page).nth(2).getByTestId("sticker-picture")).toBeVisible();
  // From a pack that is not installed: on a tap, which asks its server.
  const other = stickers(page).nth(1);
  await expect(other.getByTestId("sticker-load")).toHaveAccessibleName("Sticker, Tap to load sticker");
  await other.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await fits(page);
  await shot(page, "stickers-in-chat", testInfo);
  await other.getByTestId("sticker-load").click();
  await expect(other.getByTestId("sticker-picture")).toHaveAccessibleName("🌱 Sticker");
});

test("with images set to never, a received sticker of an installed pack waits for a tap too", async ({ page }, testInfo) => {
  await open(page, "noimages");
  const installed = stickers(page).nth(0);
  await expect(installed.getByTestId("sticker-load")).toHaveAccessibleName("Sticker, Tap to load sticker");
  await expect(stickers(page).nth(1).getByTestId("sticker-load")).toBeVisible();
  // The user's own comes all the same (StickerLoadPolicy.loadsAutomatically).
  await expect(stickers(page).nth(2).getByTestId("sticker-picture")).toBeVisible();
  await installed.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await fits(page);
  await page.screenshot({ path: `evidence/953/stickers-images-never-${testInfo.project.name}.png` });

  // Images may come by themselves again: what is on the screen is asked again.
  await page.evaluate(async () => {
    const { fake, scopeId } = window as unknown as {
      fake: { commands: { setMediaAutoDownload(scopeId: string, kind: string, level: string): Promise<unknown> } };
      scopeId: string;
    };
    await fake.commands.setMediaAutoDownload(scopeId, "image", "wifiAndCellular");
  });
  await expect(installed.getByTestId("sticker-picture")).toHaveAccessibleName("😹 Sticker");
});

test("custom emoji are drawn in the text, and a shortcode without its picture stays text", async ({ page }, testInfo) => {
  await open(page);
  const text = page.getByTestId("custom-emoji-text");
  await expect(text.getByTestId("custom-emoji")).toHaveCount(2);
  await expect(text.getByTestId("custom-emoji").first()).toHaveAttribute("alt", ":party:");
  await expect(text).toContainText(":ghost:");
  // Their pictures are not shown again as attachments.
  const message = page.locator("[data-message-id]").filter({ has: text });
  await expect(message.getByTestId("media-tile")).toHaveCount(0);
  await text.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot(page, "custom-emoji", testInfo);
});

test("the tray: emoji go in where the caret is, recents, search on a desktop, delete", async ({ page }, testInfo) => {
  await open(page);
  const field = page.getByTestId("composer-text");
  await field.fill("Hi there");
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(2, 2));
  await page.getByTestId("emoji-button").click();
  await expect(page.getByTestId("emoji-button")).toHaveAttribute("aria-expanded", "true");
  const tray = page.getByTestId("composer-tray");
  await expect(tray.getByTestId("tray-tab-emoji")).toHaveAttribute("aria-selected", "true");
  await expect(tray.getByTestId("emoji-cell").first()).toBeVisible();
  await fits(page);
  await shot(page, "tray-emoji", testInfo);

  await tray.getByRole("button", { name: "grinning face", exact: true }).click();
  await expect(field).toHaveValue("Hi😀 there");
  // Recently used comes first next time; it starts with the usual reactions.
  await expect(tray.locator("[data-section=recent] [data-testid=emoji-cell]").first()).toHaveAttribute("data-emoji", "😀");
  await tray.getByTestId("emoji-delete").click();
  await expect(field).toHaveValue("Hi there");

  // A jump to a group.
  await tray.getByTestId("emoji-rail-8").click();
  await expect(tray.getByTestId("emoji-rail-8")).toHaveAttribute("aria-pressed", "true");

  const desktop = (page.viewportSize()?.width ?? 0) >= 900;
  await expect(tray.getByTestId("emoji-search")).toHaveCount(desktop ? 1 : 0);
  if (desktop) {
    await tray.getByTestId("emoji-search").fill("cat face");
    await expect(tray.getByTestId("emoji-cell").first()).toHaveAttribute("data-emoji", "🐱");
    await tray.getByTestId("emoji-search").fill("qqqqq");
    await expect(tray.getByTestId("emoji-no-results")).toBeVisible();
  }

  await page.getByTestId("emoji-button").click();
  await expect(tray).toHaveCount(0);
});

test("the tray: a sticker is sent with the reply, packs as tabs", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("emoji-button").click();
  const tray = page.getByTestId("composer-tray");
  await tray.getByTestId("tray-tab-stickers").click();
  await expect(tray.getByTestId("sticker-picker")).toBeVisible();
  await expect(tray.getByTestId("sticker-cell")).toHaveCount(4);
  await expect(tray.getByTestId("sticker-cell").first()).toHaveAccessibleName("😺 Sticker");
  await expect(tray).toContainText("Stickers load from servers each pack’s author chose.");
  await fits(page);
  await shot(page, "tray-stickers", testInfo);

  const before = await stickers(page).count();
  await tray.getByTestId("sticker-cell").nth(3).click();
  await expect(tray).toHaveCount(0);
  await expect(stickers(page)).toHaveCount(before + 1);
});

test("no packs: the tray says so and opens the browser; adding one, sharing it, removing it", async ({ page }, testInfo) => {
  await open(page, "nopacks");
  await page.getByTestId("emoji-button").click();
  const tray = page.getByTestId("composer-tray");
  await tray.getByTestId("tray-tab-stickers").click();
  await expect(tray.getByTestId("sticker-picker-empty")).toContainText("No Stickers");
  await expect(tray.getByTestId("sticker-picker-empty")).toContainText("Add a sticker pack to send stickers.");
  await shot(page, "tray-stickers-empty", testInfo);

  await tray.getByTestId("browse-packs").click();
  const browser = page.getByTestId("sticker-packs");
  await expect(browser.getByTestId("discover")).toHaveAttribute("data-state", "found");
  await expect(browser.getByTestId("packs-installed")).toHaveCount(0);
  await expect(browser.getByTestId("sticker-pack-row")).toHaveCount(2);
  await fits(page);
  await shot(page, "packs-browser", testInfo);

  await browser.getByTestId("packs-search").fill("garden");
  await expect(browser.getByTestId("sticker-pack-row")).toHaveCount(1);
  await browser.getByTestId("packs-search").fill("nothing like it");
  await expect(browser.getByTestId("discover")).toContainText("No sticker packs match your search.");
  await browser.getByTestId("packs-search").fill("");
  await browser.getByTestId("sticker-pack-row").first().click();

  const detail = page.getByTestId("sticker-pack");
  await expect(detail).toContainText("4 stickers");
  await expect(detail.getByTestId("sticker-picture")).toHaveCount(4);
  await expect(detail.getByTestId("pack-share")).toBeVisible();
  await shot(page, "pack-detail", testInfo);
  await detail.getByTestId("pack-add").click();
  await expect(detail.getByTestId("pack-remove")).toBeVisible();
  await detail.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("packs-installed").getByTestId("sticker-pack-row")).toHaveCount(1);
  await page.getByTestId("packs-installed").getByTestId("remove-pack").click();
  await expect(page.getByTestId("packs-installed")).toHaveCount(0);
});

test("the pack browser: a link that is wrong, and relays that cannot be reached", async ({ page }, testInfo) => {
  await open(page);
  // The relays cannot be reached: by the tray, by the browser, and for its search.
  await page.evaluate(() => window.fake.fail("syncStickerPacks", { code: "StickerNetwork", details: "" }, 3));
  await page.getByTestId("emoji-button").click();
  await page.getByTestId("tray-tab-stickers").click();
  // The installed packs stay usable.
  await expect(page.getByTestId("sticker-cell")).toHaveCount(4);
  await page.getByTestId("open-sticker-packs").click();
  const browser = page.getByTestId("sticker-packs");
  // What is known is shown although the relays could not be asked.
  await expect(browser.getByTestId("discover")).toHaveAttribute("data-state", "found");
  await browser.getByTestId("packs-search").fill("zzz");
  await expect(browser.getByTestId("discover-failed")).toContainText("Couldn’t check your relays for sticker packs.");
  await shot(page, "packs-unreachable", testInfo);
  await browser.getByTestId("discover-retry").click();
  await expect(browser.getByTestId("discover")).toHaveAttribute("data-state", "noMatches");
  await browser.getByTestId("packs-search").fill("");
  await expect(browser.getByTestId("discover")).toHaveAttribute("data-state", "found");

  await expect(browser.getByTestId("pack-open-link")).toBeDisabled();
  await browser.getByTestId("pack-link").fill("not a pack");
  await browser.getByTestId("pack-open-link").click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("the reaction picker: search, a reaction, quick reactions and emoji sets", async ({ page }, testInfo) => {
  await open(page);
  const message = page.locator("[data-message-id]").filter({ hasText: "Look what I found." });
  await message.getByTestId("bubble").click({ button: "right" });
  await page.getByTestId("more-reactions").click();
  const sheet = page.getByTestId("emoji-sheet");
  await expect(sheet.getByTestId("emoji-cell").first()).toBeVisible();
  await expect(sheet.getByRole("searchbox")).toBeFocused();
  await fits(page);
  await shot(page, "reaction-picker", testInfo);
  await sheet.getByRole("searchbox").fill("rocket");
  await sheet.getByRole("button", { name: "rocket", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(message.getByTestId("reaction")).toContainText("🚀");

  // The six quick reactions.
  await message.getByTestId("bubble").click({ button: "right" });
  await page.getByTestId("more-reactions").click();
  await page.getByTestId("customize-reactions").click();
  const editor = page.getByTestId("quick-reactions");
  await expect(editor.getByTestId("quick-slot")).toHaveCount(6);
  // The reaction just used leads the six until the user chooses them; Reset brings back the usual ones.
  await expect(editor.getByTestId("quick-slot").first()).toHaveText("🚀");
  await editor.getByTestId("quick-reset").click();
  await expect(editor.getByTestId("quick-reset")).toBeDisabled();
  await expect(editor.getByTestId("quick-slot").first()).toHaveText("❤️");
  await shot(page, "quick-reactions", testInfo);
  await editor.getByTestId("quick-slot").first().click();
  await page.getByTestId("quick-choose").getByRole("searchbox").fill("grinning face");
  await page.getByTestId("quick-choose").getByRole("button", { name: "grinning face", exact: true }).click();
  await expect(editor.getByTestId("quick-slot").first()).toHaveText("😀");
  await editor.getByTestId("quick-done").click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("reactions.quick") ?? "[]")[0])).toBe("😀");

  // Emoji sets: browse, open, install, remove.
  await page.getByTestId("open-emoji-sets").click();
  const sets = page.getByTestId("emoji-sets");
  await expect(sets.getByTestId("sets-discover").getByTestId("emoji-set-row")).toHaveCount(2);
  await expect(sets).toContainText("Opening or installing a set downloads its images");
  await fits(page);
  await shot(page, "emoji-sets", testInfo);
  await sets.getByTestId("emoji-set-row").first().click();
  const set = page.getByTestId("emoji-set");
  await expect(set.getByTestId("set-skipped")).toContainText("1 emoji in this set can’t be used.");
  await expect(set).toContainText("Pictures come from emoji.example.");
  await expect(set.getByTestId("set-picture")).toHaveCount(2);
  await shot(page, "emoji-set", testInfo);
  await set.getByTestId("set-install").click();
  // The emoji that cannot be used is said once it is done.
  await expect(page.getByRole("alertdialog")).toContainText("1 emoji couldn’t be installed.");
  await page.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(set.getByTestId("set-remove")).toBeVisible();
  await set.getByTestId("set-remove").click();
  await page.getByRole("alertdialog").getByTestId("confirm").click();
  await expect(set.getByTestId("set-install")).toBeVisible();
});

test("an emoji set install shows how far it is and can be cancelled", async ({ page }) => {
  await open(page);
  const message = page.locator("[data-message-id]").filter({ hasText: "Look what I found." });
  await message.getByTestId("bubble").click({ button: "right" });
  await page.getByTestId("more-reactions").click();
  await page.getByTestId("open-emoji-sets").click();
  await page.getByTestId("emoji-set-row").first().click();
  await page.evaluate(() => window.fake.holdInstalls(true));
  const set = page.getByTestId("emoji-set");
  await set.getByTestId("set-install").click();
  await expect(set.getByTestId("set-progress")).toContainText("Installing 0 of 2");
  await set.getByTestId("set-cancel").click();
  await expect(set.getByTestId("set-install")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("keyboard: the emoji are one stop, and the arrows move", async ({ page }) => {
  await open(page);
  await page.getByTestId("emoji-button").click();
  const cells = page.getByTestId("composer-tray").getByTestId("emoji-cell");
  await cells.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(cells.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(cells.nth(9)).toBeFocused();
  await expect(cells.nth(9)).toHaveAttribute("tabindex", "0");
  await expect(cells.first()).toHaveAttribute("tabindex", "-1");
});
