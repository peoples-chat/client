// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/241/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-11-18T14:08:00Z"));
});

const open = (page: Page, query = "") => page.goto(`/tests/browser/search/index.html?${query}`);

/** Nothing is wider or higher than the screen. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function openChat(page: Page, title: string) {
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
}

// ---------------------------------------------------------------------------------------------------------------------

const shot927 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/927/${name}-${project.name}.png` });

/** The chat list's one field (m-search): it searches the chats and every message. */
const listField = (page: Page) => page.getByRole("combobox", { name: "Search" });

test("the chat list has one search, for the chats and all messages", async ({ page }, testInfo) => {
  await open(page);
  await expect(listField(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Search all messages" })).toHaveCount(0);
  await expect(page.getByTestId("open-global-search")).toHaveCount(0);
  const field = listField(page);

  await field.fill("everything");
  const results = page.getByTestId("global-search-results");
  await expect(results).toBeVisible();
  await expect(results.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
  await expect(results.getByRole("option")).toHaveCount(1);
  await expect(results.getByRole("option").first()).toContainText("Old flat");
  await expect(results.locator(".search-mark")).toHaveText("everything");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await field.fill("Book");
  await expect(page.getByTestId("global-search-chats")).toHaveText("Chats");
  await expect(page.getByTestId("chat-scroller")).toContainText("Book club");

  // Chats, then Messages, in the list's column; the keyboard's choice is the field's active option.
  await field.fill("tent");
  await expect(page.getByTestId("global-search-chats")).toBeVisible();
  await expect(page.getByTestId("chat-scroller")).toContainText("Weekend trip");
  await expect(results.getByRole("option").first()).toBeVisible();
  await field.press("ArrowDown");
  const chosen = results.getByRole("option", { selected: true });
  await expect(chosen).toHaveCount(1);
  await expect(field).toHaveAttribute("aria-activedescendant", (await chosen.getAttribute("id")) ?? "");
  await expect(field).toBeFocused();
  await fits(page);
  await shot927(page, "list-search-results", testInfo);

  await field.fill("zebra");
  await expect(page.getByTestId("global-search-empty")).toContainText("No results");
  await shot927(page, "list-search-empty", testInfo);

  await field.fill("e");
  await expect(page.getByTestId("global-search-truncated")).toBeAttached();
  await expect(results.getByRole("option")).toHaveCount(50);
});

test("a result opens its chat at the message, with the same search", async ({ page }, testInfo) => {
  await open(page);
  const field = listField(page);
  await field.fill("plan");
  await expect(page.getByTestId(/^global-search-result-/).first()).toBeVisible();
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  const chosen = page.getByRole("option", { selected: true });
  await expect(chosen).toHaveCount(1);
  const messageId = ((await chosen.getAttribute("data-testid")) ?? "").replace("global-search-result-", "");
  await field.press("Enter");
  await expect(page.getByTestId("conversation-search")).toBeVisible();
  await expect(page.getByTestId("conversation-search-field")).toHaveValue("plan");
  await expect(page.getByTestId("conversation-search-status")).toHaveText(/^\d+ of \d+$/);
  await expect(page.locator(`[data-message-id="${messageId}"]`)).toBeInViewport();
  await shot(page, "all-opened", testInfo);
});

test("searching all messages while it searches, and when it fails", async ({ page }, testInfo) => {
  await open(page, "hold=searchMessages");
  await listField(page).fill("plan");
  await expect(page.getByTestId("global-search-searching")).toContainText("Searching message history…");
  await shot927(page, "list-search-searching", testInfo);

  await open(page, "fail=searchMessages:StorageBusy");
  await listField(page).fill("plan");
  const failed = page.getByTestId("global-search-failed");
  await expect(failed).toContainText("Search failed");
  await expect(failed.getByRole("button", { name: "Try again" })).toBeVisible();
  await fits(page);
  await shot927(page, "list-search-failed", testInfo);
});

// ---------------------------------------------------------------------------------------------------------------------

test("searching in a conversation", async ({ page }, testInfo) => {
  await open(page);
  await openChat(page, "Weekend trip");
  await page.getByRole("button", { name: "Search messages" }).click();
  const field = page.getByRole("searchbox", { name: "Search messages" });
  await expect(field).toBeFocused();
  await field.fill("plan");
  const status = page.getByTestId("conversation-search-status");
  await expect(status).toHaveText("1 of 43");
  await expect(page.getByTestId("conversation-search-next")).toBeDisabled();
  const highlighted = () => page.evaluate(() => CSS.highlights.get("search-match")?.size ?? 0);
  await expect.poll(highlighted).toBe(1);

  await field.press("ArrowUp");
  await expect(status).toHaveText("2 of 43");
  await page.getByRole("button", { name: "Previous match" }).click();
  await expect(status).toHaveText("3 of 43");
  await page.getByRole("button", { name: "Next match" }).click();
  await expect(status).toHaveText("2 of 43");
  await expect.poll(highlighted).toBe(1);
  await fits(page);
  await shot(page, "conversation-search", testInfo);
  await shot927(page, "conversation-highlight", testInfo);

  // The order a keyboard goes through it.
  await field.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Previous match" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Next match" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close" })).toBeFocused();

  await field.fill("zebra");
  await expect(status).toHaveText("No matches");
  await shot(page, "conversation-search-none", testInfo);

  await field.press("Escape");
  await expect(field).toHaveValue("");
  await field.press("Escape");
  await expect(page.getByTestId("conversation-search")).toHaveCount(0);
});

test("searching in a conversation while it reads, and when it cannot", async ({ page }, testInfo) => {
  await open(page, "hold=conversationSearchMatches");
  await openChat(page, "Weekend trip");
  await page.getByRole("button", { name: "Search messages" }).click();
  await page.getByRole("searchbox", { name: "Search messages" }).fill("plan");
  await expect(page.getByTestId("conversation-search-status")).toHaveText("Searching…");
  await shot(page, "conversation-search-reading", testInfo);

  await open(page, "fail=conversationSearchMatches:StorageBusy");
  await openChat(page, "Weekend trip");
  await page.getByRole("button", { name: "Search messages" }).click();
  await page.getByRole("searchbox", { name: "Search messages" }).fill("plan");
  await expect(page.getByTestId("conversation-search-status")).toHaveText("Search failed");
  await shot(page, "conversation-search-failed", testInfo);
});

// ---------------------------------------------------------------------------------------------------------------------

const shot957 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/957/${name}-${project.name}.png` });

/** #957: Rust reads and matches the pages; the web view asks once per query and reads no page of history itself. */
test("both searches ask Rust for their matches and read no page themselves", async ({ page }, testInfo) => {
  await open(page);
  const calls = (name: "searchMessages" | "conversationSearchMatches" | "timelineMessages") =>
    page.evaluate((command) => window.fake.calls(command).length, name);
  const field = listField(page);
  await field.fill("plan");
  const results = page.getByTestId("global-search-results");
  await expect(results.getByRole("option").first()).toBeVisible();
  await expect(results.locator(".search-mark").first()).toHaveText(/^plan$/i);
  expect(await calls("searchMessages")).toBe(1);
  expect(await calls("timelineMessages")).toBe(0);
  await fits(page);
  await shot957(page, "all-messages", testInfo);

  await field.fill("");
  await openChat(page, "Weekend trip");
  const before = await calls("timelineMessages");
  await page.getByRole("button", { name: "Search messages" }).click();
  await page.getByRole("searchbox", { name: "Search messages" }).fill("plan");
  await expect(page.getByTestId("conversation-search-status")).toHaveText("1 of 43");
  expect(await calls("conversationSearchMatches")).toBe(1);
  expect(await calls("timelineMessages")).toBe(before);
  await fits(page);
  await shot957(page, "conversation", testInfo);
});

// ---------------------------------------------------------------------------------------------------------------------

async function openLibrary(page: Page, query = "media") {
  await open(page, query);
  await openChat(page, "Book club");
  await page.getByRole("button", { name: "View shared media" }).click();
  await expect(page.getByRole("heading", { name: "Shared media", exact: true })).toBeVisible();
}

test("the shared media library", async ({ page }, testInfo) => {
  await openLibrary(page);
  const kinds = page.getByRole("group", { name: "Shared media type" });
  await expect(kinds.getByRole("button", { name: "Media" })).toHaveAttribute("aria-pressed", "true");
  const months = page.locator(".shared-media-month");
  await expect(months).toHaveText(["November 2026", "October 2026"]);
  await expect(page.locator(".shared-media-tile img")).toHaveCount(7);
  await expect(page.getByRole("button", { name: "walk.mp4" })).toBeVisible();
  await fits(page);
  await shot(page, "media", testInfo);

  await kinds.getByRole("button", { name: "Voice" }).click();
  await expect(page.getByRole("button", { name: "Go to message: Voice message" })).toContainText("audio/ogg · ");
  await shot(page, "media-voice", testInfo);

  await kinds.getByRole("button", { name: "Files" }).click();
  await expect(page.getByRole("button", { name: "Go to message: reading-list.pdf" })).toContainText("application/pdf");
  await shot(page, "media-files", testInfo);

  await kinds.getByRole("button", { name: "Links" }).click();
  await expect(page.getByRole("button", { name: /^Go to message: https:\/\// })).toHaveCount(3);
  await expect(page.getByTestId("idn-warning")).toHaveCount(1);
  await fits(page);
  await shot(page, "media-links", testInfo);
  await shot927(page, "media-links", testInfo);

  await page.getByRole("button", { name: "Open link" }).nth(1).click();
  const asked = page.getByRole("alertdialog", { name: "Open this link?" });
  await expect(asked).toContainText("https://xn--bcher-kva.example");
  await expect(asked).toContainText("This address uses international characters and may be misleading.");
  await shot(page, "media-open-link", testInfo);
  await asked.getByRole("button", { name: "Cancel" }).click();

  // A link leads back to its message.
  await page.getByRole("button", { name: "Go to message: https://library.example/events" }).click();
  await expect(page.getByTestId("shared-media")).toHaveCount(0);
  await expect(page.getByTestId("timeline")).toBeVisible();
});

test("the shared media grid asks only for the pictures on the screen, and keeps them at the tile's size", async ({ page }, testInfo) => {
  await openLibrary(page, "media&many=60");
  const tiles = page.getByTestId(/^shared-media-tile-/);
  await expect(tiles).toHaveCount(68);
  const shown = tiles.filter({ has: page.locator("img") });
  await expect(shown.first()).toBeVisible();
  // The ones below the screen were not asked for (GroupSharedMediaThumbnail's task runs as a cell appears).
  const last = tiles.last();
  await expect(last).toHaveAttribute("data-state", "idle");
  expect(await shown.count()).toBeLessThan(68);
  const asked = () => page.evaluate(() => window.fake.calls("requestAutomaticAttachment").length);
  const before = await asked();
  expect(before).toBeLessThan(68);

  // Each is kept at 120 points on this screen at most, not at the picture's size, and is drawn when it is needed.
  const picture = page.locator(".shared-media-tile img[src^='blob:']").first();
  await expect(picture).toBeVisible();
  await expect(picture).toHaveAttribute("loading", "lazy");
  const shorter = () => picture.evaluate((element: HTMLImageElement) => Math.min(element.naturalWidth, element.naturalHeight));
  await expect.poll(shorter).toBeGreaterThan(0);
  const most = await page.evaluate(() => Math.ceil(120 * window.devicePixelRatio));
  expect(await shorter()).toBeLessThanOrEqual(most);
  // Every tile on the screen comes to show its picture.
  const onScreenDrawn = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".shared-media-tile")]
        .filter((tile) => {
          const { top, bottom } = tile.getBoundingClientRect();
          return bottom > 0 && top < window.innerHeight;
        })
        .every((tile) => (tile.querySelector("img")?.naturalWidth ?? 0) > 0),
    );
  await expect.poll(onScreenDrawn, { timeout: 30_000 }).toBe(true);
  await fits(page);
  await page.screenshot({ path: `evidence/953/shared-media-grid-${testInfo.project.name}.png` });

  await last.scrollIntoViewIfNeeded();
  await expect(last).toHaveAttribute("data-state", "shown");
  expect(await asked()).toBeGreaterThan(before);
});

test("the shared media library when empty, loading, failed, or waiting for a tap", async ({ page }, testInfo) => {
  await open(page);
  await openChat(page, "Ana");
  await page.getByRole("button", { name: "View shared media" }).click();
  await expect(page.getByTestId("shared-media-empty")).toHaveText("No photos or videos");
  await fits(page);
  await shot(page, "media-empty", testInfo);

  await openLibrary(page, "media&hold=attachmentHistoryPage");
  await expect(page.getByTestId("shared-media-media").getByRole("status")).toBeVisible();
  await shot(page, "media-loading", testInfo);

  await openLibrary(page, "media&fail=attachmentHistoryPage:StorageBusy");
  await expect(page.getByTestId("shared-media-failed")).toContainText("Couldn't load shared media.");
  await shot(page, "media-failed", testInfo);

  await openLibrary(page, "media&blocked");
  const waiting = page.getByRole("button", { name: "Load photo-0.jpg" });
  await expect(waiting).toBeVisible();
  await shot(page, "media-waiting", testInfo);
  await waiting.click();
  await expect(page.getByTestId(/^shared-media-tile-/).filter({ has: page.locator("img") })).toHaveCount(1);
});
