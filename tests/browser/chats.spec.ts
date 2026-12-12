// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { toSettings } from "./shell/toSettings";

const url = (query = "") => `/tests/browser/chats/index.html?${query}`;
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/219/${name}-${project.name}.png` });
const id = (number: number) => number.toString(16).padStart(32, "0");
const chat = (page: Page, number: number) => page.getByTestId(`chat-${id(number)}`);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

const open = (page: Page, query = "") => page.goto(url(query));

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The same times in every picture.
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("the list, its rows and filters", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await open(page);
  const list = page.getByRole("list", { name: "Chats" });
  // With the two groups you left or were removed from (#978).
  await expect(list.getByRole("listitem")).toHaveCount(10);
  await expect(list.getByRole("listitem").first()).toContainText("Astrid Holm");
  await expect(chat(page, 2)).toHaveAccessibleName(/Familien.*Mor: Dinner at ours on Sunday\?.*2 unread messages/);
  await expect(chat(page, 3)).toContainText("Karen Winther");
  await expect(chat(page, 3)).toContainText("Wants to chat with youRequest");
  await expect(chat(page, 5)).toContainText("Draft: I will be a bit late");
  await expect(chat(page, 6)).toContainText("Voice message");
  await expect(chat(page, 8)).toContainText("99+");
  await fits(page);
  await shot(page, "chats", testInfo);

  expect(errors).toEqual([]);
});

/** Pictures of #1079: the fixed filter over the list. */
const shot1079 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1079/${name}-${project.name}.png` });

test("a fixed filter: All, Direct, Groups and Archived, the only way to the archive (#1079)", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  const list = page.getByRole("list", { name: "Chats" });
  const chips = page.getByRole("group", { name: "Filter chats" }).getByRole("button");
  await expect(chips).toHaveText(["All", "Direct", "Groups", "Archived"]);
  await expect(page.getByTestId("list-filter-all")).toHaveAttribute("aria-pressed", "true");
  // The four chips are all in the list's column, wrapping as the design's do when it is narrow.
  const boxes = await chips.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
  const listBox = await page.getByTestId("chats").boundingBox();
  expect(Math.max(...boxes.map((box: DOMRect) => box.right))).toBeLessThanOrEqual((listBox?.x ?? 0) + (listBox?.width ?? 0));
  // All: every active chat, the groups you left among them by their activity; no Archived row, no folder.
  await expect(list.getByRole("listitem")).toHaveCount(10);
  await expect(page.getByTestId("archived-row")).toHaveCount(0);
  await expect(page.getByText(/folder/i)).toHaveCount(0);
  await expect(list.getByRole("listitem").nth(8)).toContainText("You left");
  await expect(list.getByRole("listitem").nth(9)).toContainText("You were removed");
  await fits(page);
  await shot1079(page, "all", testInfo);

  await page.getByTestId("list-filter-direct").click();
  await expect(list.getByRole("listitem")).toHaveCount(6);
  await expect(list).toContainText("Astrid Holm");
  await expect(list).not.toContainText("Familien");
  await fits(page);
  await shot1079(page, "direct", testInfo);

  await page.getByTestId("list-filter-groups").click();
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list).toContainText("Familien");
  await expect(list).not.toContainText("Astrid Holm");
  await fits(page);
  await shot1079(page, "groups", testInfo);

  // The archive is reached through Archived.
  await page.getByTestId("list-filter-archived").click();
  const archived = page.getByRole("list", { name: "Archived" });
  await expect(archived.getByRole("listitem")).toHaveCount(1);
  await expect(chat(page, 9)).toContainText("Old flat");
  await fits(page);
  await shot1079(page, "archived", testInfo);
  await chat(page, 9).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Old flat");
  if (isDesktop(testInfo)) await shot1079(page, "archived-open", testInfo);
  else await page.getByTestId("back").click();

  // Unarchiving moves it back to All, and the empty filter says so.
  await chat(page, 9).click({ button: "right" });
  await page.getByTestId("action-unarchive").click();
  await expect(page.getByTestId("list-filter-empty-archived")).toHaveText("No archived chatsChats you archive will appear here.");
  await fits(page);
  await shot1079(page, "archived-empty", testInfo);
  await page.getByTestId("list-filter-all").click();
  await expect(list.getByRole("listitem")).toHaveCount(11);
  await expect(chat(page, 9)).toBeVisible();
  expect(errors).toEqual([]);
});

test("opening a chat", async ({ page }, testInfo) => {
  await open(page);
  await chat(page, 2).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Familien");
  await fits(page);
  await shot(page, "open", testInfo);
  if (isDesktop(testInfo)) {
    await expect(chat(page, 2)).toHaveAttribute("aria-current", "true");
  } else {
    await page.getByTestId("back").click();
    await expect(chat(page, 2)).toBeFocused();
  }
});

test("the menu of a chat", async ({ page }, testInfo) => {
  await open(page);
  await chat(page, 1).click({ button: "right" });
  const menu = page.getByTestId(isDesktop(testInfo) ? "chat-menu" : "chat-actions");
  await expect(menu.getByText("Unpin")).toBeVisible();
  await expect(menu.getByRole(isDesktop(testInfo) ? "menuitem" : "button")).toContainText(
    isDesktop(testInfo)
      ? ["Unpin", "Mute notifications", "Mark as unread", "Archive"]
      : ["", "Unpin", "Mute notifications", "Mark as unread", "Archive"],
  );
  await fits(page);
  await shot(page, "menu", testInfo);

  await page.getByTestId("action-mute").click();
  await expect(page.getByTestId("mute-picker")).toContainText("Choose how long to mute Astrid Holm.");
  await expect(page.getByTestId("mute-picker")).toContainText("Mute notifications");
  await expect(page.getByTestId("mute-indefinitely")).toHaveText("Until I turn it back on");
  await shot(page, "mute", testInfo);
  await page.getByTestId("mute-eightHours").click();
  await expect(chat(page, 1).getByLabel("Muted")).toBeVisible();
});

test("a chat with unread messages is marked as read from the list (#960)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/960/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await open(page);
  await expect(chat(page, 2).getByRole("img", { name: "2 unread messages" })).toBeVisible();
  if (isDesktop(testInfo)) {
    await chat(page, 2).click({ button: "right" });
    await expect(page.getByTestId("chat-menu").getByRole("menuitem")).toContainText([
      "Pin",
      "Mute notifications",
      "Mark as read",
      "Archive",
    ]);
    await fits(page);
    await evidence("mark-read-menu");
    await page.getByTestId("action-read").click();
  } else {
    // A swipe from the start shows it first, nearest the edge.
    await chat(page, 2).evaluate((row) => {
      const box = row.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const send = (type: string, at: number) =>
        row.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: at, clientY: y }),
        );
      send("pointerdown", x);
      for (let step = 1; step <= 8; step += 1) send("pointermove", x + (130 * step) / 8);
      send("pointerup", x + 130);
    });
    await expect(page.getByTestId("swipe-read")).toBeVisible();
    await expect(page.getByTestId("swipe-read")).toHaveAccessibleName("Mark as read");
    await fits(page);
    await evidence("mark-read-swipe");
    await page.getByTestId("swipe-read").click();
  }
  await expect(chat(page, 2).getByRole("img", { name: /unread/i })).toHaveCount(0);
  await expect(chat(page, 2)).toContainText("Dinner at ours on Sunday?");
  await evidence("mark-read-done");
});

test("with the keyboard", async ({ page }, testInfo) => {
  await open(page);
  await chat(page, 1).focus();
  await page.keyboard.press("ArrowDown");
  await expect(chat(page, 2)).toBeFocused();
  // The last row is the oldest group you were removed from (#978); the left groups load after the chats.
  await expect(chat(page, 11)).toHaveCount(1);
  await page.keyboard.press("End");
  await expect(chat(page, 11)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(chat(page, 1)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId(`more-${id(1)}`)).toBeFocused();
  await shot(page, "keyboard", testInfo);
  await page.keyboard.press("Enter");
  if (isDesktop(testInfo)) {
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
  } else {
    await page.getByTestId("action-unread").focus();
  }
  await page.keyboard.press("Enter");
  await expect(chat(page, 1).getByRole("img", { name: "Unread" })).toBeVisible();
  await expect(page.getByTestId(`more-${id(1)}`)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-title")).toHaveText("Astrid Holm");
});

test("a swipe shows the actions, and a long one does the first", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "A desktop has the context menu.");
  await open(page);
  const swipe = (number: number, by: number, end = true) =>
    chat(page, number).evaluate(
      (row, [distance, ends]) => {
        const box = row.getBoundingClientRect();
        const y = box.top + box.height / 2;
        const x = box.left + box.width / 2;
        const send = (type: string, at: number) =>
          row.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: at, clientY: y }),
          );
        send("pointerdown", x);
        for (let step = 1; step <= 8; step += 1) send("pointermove", x + (distance * step) / 8);
        if (ends) send("pointerup", x + distance);
      },
      [by, end] as const,
    );
  await swipe(2, -130);
  await expect(page.getByTestId("swipe-mute")).toBeVisible();
  await expect(page.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
  await shot(page, "swipe-end", testInfo);
  // A press on the row brings it back and does not open the chat.
  await chat(page, 2).click();
  await expect(page.getByTestId("swipe-mute")).toBeHidden();
  await expect(chat(page, 2)).toBeVisible();

  await swipe(4, 130);
  await expect(page.getByTestId("swipe-unread")).toBeVisible();
  await shot(page, "swipe-start", testInfo);
  await page.getByTestId("swipe-pin").click();
  await expect(page.getByRole("listitem").first()).toContainText("Jonas Kjær");

  await swipe(5, 300);
  await expect(chat(page, 5).getByRole("img", { name: "Unread" })).toBeVisible();
});

test("a long list is drawn in part, pages, and keeps its place", async ({ page }, testInfo) => {
  await open(page, "chats=500");
  const items = page.getByRole("listitem");
  await expect(items.first()).toContainText("Group 1");
  expect(await items.count()).toBeLessThan(40);
  const scroller = page.getByTestId("chat-scroller");
  await scroller.hover();
  for (let step = 0; step < 12; step += 1) {
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(220);
  }
  expect(await items.count()).toBeLessThan(40);
  const first = await scroller.evaluate((box) => {
    const top = box.getBoundingClientRect().top;
    const rows = [...box.querySelectorAll("li")];
    const row = rows.find((item) => item.getBoundingClientRect().bottom > top + 1);
    return { id: row?.dataset.id ?? "", offset: (row?.getBoundingClientRect().top ?? 0) - top };
  });
  expect(Number.parseInt(first.id, 16)).toBeGreaterThan(150);
  await fits(page);
  await shot(page, "long", testInfo);

  // A chat that leaves the window above it: the row stays where it is on screen.
  const before = await page.evaluate(([row]) => document.querySelector(`li[data-id="${row}"]`)?.getBoundingClientRect().top, [first.id]);
  await page.evaluate(async (gone) => {
    const { fake } = window as unknown as { fake: { commands: Record<string, (...args: unknown[]) => Promise<{ data: { scopeId: string } }>> } };
    const scope = await fake.commands.activateAccountScope?.("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
    await fake.commands.setGroupArchived?.(scope?.data.scopeId, gone, true);
  }, id(Number.parseInt(first.id, 16) - 5));
  await expect
    .poll(() => page.evaluate(([row]) => document.querySelector(`li[data-id="${row}"]`)?.getBoundingClientRect().top, [first.id]))
    .toBeCloseTo(before ?? 0, 0);

  // Pressed without scrolling to it, which would page back instead.
  await page.getByTestId("return-to-newest").evaluate((button) => (button as HTMLElement).click());
  await expect(items.first()).toContainText("Group 1");
  expect(await scroller.evaluate((box) => box.scrollTop)).toBe(0);
  // Once the list has settled where it was shown, the Archived row above the first chat is still on screen (#978).
  await page.waitForTimeout(1000);
  expect(await scroller.evaluate((box) => box.scrollTop)).toBe(0);
});

test("a long list keeps its place while a chat is open over it", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "A desktop shows the list beside the chat.");
  await open(page, "chats=500");
  const scroller = page.getByTestId("chat-scroller");
  await scroller.hover();
  for (let step = 0; step < 12; step += 1) {
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(220);
  }
  await expect(page.getByTestId("return-to-newest")).toBeAttached();
  const seen = await scroller.evaluate((box) => {
    const top = box.getBoundingClientRect().top;
    const inside = [...box.querySelectorAll("li")].filter((row) => row.getBoundingClientRect().top > top);
    const row = inside[3];
    return { id: row?.dataset.id ?? "", top: row?.getBoundingClientRect().top ?? 0 };
  });
  const number = Number.parseInt(seen.id, 16);
  expect(number).toBeGreaterThan(150);

  // A last bit of scrolling, and a tap before it is over.
  await chat(page, number).evaluate((row) => {
    const box = row.closest<HTMLElement>(".chat-scroller");
    if (box) box.scrollTop += 10;
    return new Promise<void>((done) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          (row as HTMLElement).focus({ preventScroll: true });
          (row as HTMLElement).click();
          done();
        }),
      ),
    );
  });
  await expect(page.getByTestId("chat-title")).toHaveText(`Group ${number}`);
  await expect(scroller).toBeHidden();
  const calls = () =>
    page.evaluate(() => {
      const { fake } = window as unknown as { fake: { calls(name: string): string[][] } };
      return { pages: fake.calls("pageChatListWindow").map((call) => call[2]), anchors: fake.calls("setChatListWindowAnchor").length };
    });
  const before = await calls();
  await page.evaluate(
    async ([far, above, read]) => {
      const { fake } = window as unknown as { fake: { commands: Record<string, (...args: unknown[]) => Promise<{ data: { scopeId: string } }>> } };
      const scope = await fake.commands.activateAccountScope?.("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
      await fake.commands.setChatPinned?.(scope?.data.scopeId, far, true);
      await fake.commands.setGroupArchived?.(scope?.data.scopeId, above, true);
      await fake.commands.setChatManuallyUnread?.(scope?.data.scopeId, read, true);
    },
    [id(number + 60), id(number - 8), id(number + 1)] as const,
  );
  await page.waitForTimeout(500);
  expect(await calls()).toEqual(before);

  await page.getByTestId("back").click();
  await expect(chat(page, number)).toBeFocused();
  const top = () => page.evaluate((row) => document.querySelector(`li[data-id="${row}"]`)?.getBoundingClientRect().top, seen.id);
  expect(await top()).toBeCloseTo(seen.top - 10, 0);
  // It is still there once everything settled.
  await page.waitForTimeout(500);
  expect(await top()).toBeCloseTo(seen.top - 10, 0);
  expect((await calls()).pages.slice(before.pages.length)).not.toContain("backward");
  await expect(chat(page, number + 1).getByRole("img", { name: "Unread" })).toBeVisible();
  await shot(page, "kept-place", testInfo);
});

test("a search that finds more than it can show", async ({ page }, testInfo) => {
  test.slow();
  await open(page, "chats=501");
  await page.getByTestId("chat-search").fill("group");
  const scroller = page.getByTestId("chat-scroller");
  await expect(chat(page, 1)).toBeVisible();
  const note = page.getByText("Showing the first 500 matches. Refine your search to see the rest.");
  await expect(note).toHaveCount(0);
  await expect(async () => {
    await scroller.evaluate((box) => box.scrollTo(0, box.scrollHeight));
    await page.waitForTimeout(220);
    await expect(note).toBeInViewport({ ratio: 0.9, timeout: 100 });
  }).toPass({ timeout: 30_000 });
  await expect(chat(page, 500)).toBeVisible();
  await expect(page.getByTestId("load-more")).toHaveCount(0);
  await fits(page);
  await shot(page, "search-truncated", testInfo);
});

test("searching", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("chat-search").fill("lift");
  const items = page.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await shot(page, "search", testInfo);
  await page.getByTestId("chat-search").fill("nothing like it");
  await expect(page.getByText("No results")).toBeVisible();
  await shot(page, "search-none", testInfo);
  await page.getByTestId("chat-search").press("Escape");
  await expect(items).toHaveCount(10);

  await open(page, "hold=chatListIds");
  await page.getByTestId("chat-search").fill("lift");
  await expect(page.getByRole("status").filter({ hasText: "Searching…" })).toBeVisible();
  await shot(page, "search-loading", testInfo);
  await open(page, "refuse=chatListIds");
  await page.getByTestId("chat-search").fill("lift");
  // The messages are searched in the same chats, so that search says it failed too.
  await expect(page.getByRole("alert").filter({ hasText: "Search couldn't be completed." })).toBeVisible();
  await shot(page, "search-failed", testInfo);
});

test("empty, loading and failed", async ({ page }, testInfo) => {
  await open(page, "chats=none&first");
  // A signed-in profile is never told "No chats yet" (#396): it is helped to get set up.
  await expect(page.getByTestId("get-set-up")).toBeVisible();
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  await fits(page);
  await shot(page, "empty", testInfo);
  // The four chips stay while there is nothing to show (#1079), and each empty filter says so in words.
  await expect(page.getByRole("group", { name: "Filter chats" }).getByRole("button")).toHaveText([
    "All",
    "Direct",
    "Groups",
    "Archived",
  ]);
  await page.getByTestId("list-filter-direct").click();
  await expect(page.getByTestId("list-filter-empty-direct")).toHaveText("No one-to-one chats");
  await fits(page);
  await page.screenshot({ path: `evidence/1079/empty-direct-${testInfo.project.name}.png` });
  await page.getByTestId("list-filter-groups").click();
  await expect(page.getByTestId("list-filter-empty-groups")).toHaveText("No groups");
  await page.screenshot({ path: `evidence/1079/empty-groups-${testInfo.project.name}.png` });

  await open(page, "chats=none&first");
  await expect(page.getByTestId("first-invite")).toBeVisible();
  await fits(page);
  await shot(page, "first", testInfo);

  await open(page, "chats=archived");
  await expect(page.getByTestId("list-all-archived")).toContainText("All your chats are archived");
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  if (isDesktop(testInfo)) await expect(page.getByText("Select a chat")).toBeVisible();
  // Everything archived: Archived still leads to them (#1079).
  await page.getByTestId("list-filter-archived").click();
  await expect(page.getByRole("list", { name: "Archived" }).getByRole("listitem")).not.toHaveCount(0);
  await page.screenshot({ path: `evidence/1079/all-archived-${testInfo.project.name}.png` });

  await open(page, "hold=openChatListWindow");
  await expect(page.getByTestId("list").getByRole("status")).toContainText("Loading");
  await shot(page, "loading", testInfo);
  await open(page, "refuse=openChatListWindow");
  await expect(page.getByTestId("list").getByRole("alert")).toContainText("Couldn't load chats");
  await fits(page);
  await shot(page, "failed", testInfo);
});

test("a failed action says so", async ({ page }, testInfo) => {
  await open(page, "refuse=setChatPinned");
  await chat(page, 2).click({ button: "right" });
  await page.getByTestId("action-pin").click();
  await expect(page.getByText("Couldn't update pin")).toBeVisible();
  await expect(page.getByText("Try again.")).toBeVisible();
  await shot(page, "pin-failed", testInfo);
});

test("the narrow list", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "A phone has no narrow list.");
  await page.addInitScript(() => localStorage.setItem("layout.chatListWidth", "84"));
  await open(page);
  await expect(chat(page, 2)).toHaveAccessibleName(/^Familien/);
  await fits(page);
  await shot(page, "collapsed", testInfo);
  await chat(page, 2).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Familien");
  // No chips in the narrow list, so it shows All: the active chats, not the archived one (#1079).
  await expect(page.getByTestId("list-filters")).toHaveCount(0);
  await expect(chat(page, 9)).toHaveCount(0);
  await expect(page.getByTestId("archived-row")).toHaveCount(0);
});

// #941: a direct chat with somebody blocked does not show their last message.
test("a direct chat with somebody blocked", async ({ page }, testInfo) => {
  await open(page);
  await expect(chat(page, 1)).toContainText("Astrid Holm");
  const peer = (1).toString(16).padStart(64, "0");
  await page.evaluate(
    (key) => (window as unknown as { fake: { setBlockedUsers(ids: string[]): void } }).fake.setBlockedUsers([key]),
    peer,
  );
  await expect(chat(page, 1)).toContainText("You blocked this user");
  await fits(page);
  await page.screenshot({ path: `evidence/941/chats-blocked-${testInfo.project.name}.png` });
});

// #944: pictures in the chat list, the header and the profiles, and what is unread in the other profiles.
test("pictures of chats and profiles", async ({ page }, testInfo) => {
  const shot944 = (name: string) => page.screenshot({ path: `evidence/944/${name}-${testInfo.project.name}.png` });
  const pictureOf = (within: Locator) => within.getByTestId("avatar-picture");
  /** Drawn: the browser has decoded it. */
  const drawn = async (within: Locator) => {
    await expect(pictureOf(within)).toBeVisible();
    await expect.poll(() => pictureOf(within).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  };
  await open(page, "pictures");
  // A person and a group whose picture MDK keeps, one that the profile names, one that was fetched when the row showed.
  for (const number of [1, 2, 4, 5]) await drawn(chat(page, number));
  // The others keep their initials.
  await expect(pictureOf(chat(page, 3))).toHaveCount(0);
  await expect(chat(page, 3).locator(".ui-avatar")).toHaveText("KW");
  const own = page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "chat-list-profile");
  await drawn(own);
  await expect(own).toHaveAccessibleName(/3 unread messages in your other profiles$/);
  await expect(own.getByTestId(/-unread$/)).toHaveText("3");
  await fits(page);
  await shot944("chats");

  await chat(page, 1).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Astrid Holm");
  await drawn(page.getByTestId("open-details"));
  await fits(page);
  await shot944("header-person");
  if (!isDesktop(testInfo)) await page.getByTestId("back").click();
  await chat(page, 2).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Familien");
  await drawn(page.getByTestId("main"));
  await shot944("header-group");
  if (!isDesktop(testInfo)) await page.getByTestId("back").click();

  await toSettings(page, isDesktop(testInfo));
  await drawn(page.getByTestId("account-summary").first());
  await fits(page);
  await shot944("settings");
  await openAdvanced(page);
  await page.getByTestId("other-profiles").click();
  const profiles = page.getByTestId("switcher").getByTestId(/^profile-/);
  await expect(profiles).toHaveCount(3);
  await drawn(profiles.nth(0));
  await drawn(profiles.nth(1));
  await expect(pictureOf(profiles.nth(2))).toHaveCount(0);
  await expect(profiles.nth(1)).toContainText("3");
  await fits(page);
  await shot944("profiles");
});
