// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

declare global {
  interface Window {
    people: string[];
  }
}

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/226/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", permissions: ["clipboard-read", "clipboard-write"] });

const start = new Date("2026-03-02T09:30:00Z");

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(start);
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/**
 * The page's timers stand still meanwhile: a toast that goes after a few seconds is still there when it is looked at, however
 * slow the machine is.
 */
async function stopped(page: Page, during: () => Promise<void>) {
  await page.clock.pauseAt(start);
  try {
    await during();
  } finally {
    await page.clock.resume();
  }
}

/** What was copied. Writing it takes its own time. */
const clipboard = (page: Page) => expect.poll(() => page.evaluate(() => navigator.clipboard.readText()));
/** The browser keeps the clipboard from one test to the next: an earlier copy of the same text is no copy. */
const emptyClipboard = (page: Page) => page.evaluate(() => navigator.clipboard.writeText(""));

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const rows = (page: Page) => page.getByTestId("action-row");
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const menu = (page: Page) => page.getByTestId("action-menu");
const item = (page: Page, id: string) => menu(page).getByTestId(`action-${id}`);

async function open(page: Page, search = "", chat = "Book club") {
  await page.goto(`/tests/browser/actions/index.html?chat=${encodeURIComponent(chat)}${search}`);
  await page.getByTestId("open-chat").click();
  await expect(rows(page).last()).toBeInViewport();
}

/** One of the user's own, and one of another's, at the end. */
async function write(page: Page, own = "Yes, around three.", other = "Are you coming?") {
  await page.evaluate(
    ([mine, theirs]) => {
      const [self, ana] = window.people;
      const tokens = (content: string) => ({
        blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content }] }],
        truncated: false,
        blankLinesBefore: [0],
      });
      window.fake.receiveEvent(window.group, { timeline: { sender: ana, plaintext: theirs, contentTokens: tokens(theirs ?? "") } });
      window.fake.receiveEvent(window.group, {
        timeline: { sender: self, direction: "sent", plaintext: mine, contentTokens: tokens(mine ?? "") },
      });
    },
    [own, other],
  );
  await expect(row(page, own)).toBeInViewport();
}

async function openMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

async function choose(page: Page, message: Locator, id: string) {
  await openMenu(page, message);
  await item(page, id).click();
  await expect(menu(page)).toBeHidden();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function inside(page: Page, part: Locator) {
  const box = await part.boundingBox();
  const size = page.viewportSize();
  if (!box || !size) throw new Error("not shown");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
}

test("the menu of an own message and of another's", async ({ page }, testInfo) => {
  await open(page, "&picker");
  await write(page);
  await openMenu(page, row(page, "Yes, around three."));
  await expect(menu(page).getByRole("menuitem")).toHaveText(["Reply", "Forward", "Copy", "Edit", "Select", "Info", "Delete"]);
  await expect(menu(page).getByRole("button", { name: /^React with/ })).toHaveCount(6);
  await inside(page, menu(page).getByRole("menu"));
  await inside(page, menu(page).getByRole("group", { name: "Reactions" }));
  await fits(page);
  await shot(page, "menu-own", testInfo);
  await page.mouse.click(5, 5);
  await expect(menu(page)).toBeHidden();

  await openMenu(page, row(page, "Are you coming?"));
  await expect(menu(page).getByRole("menuitem")).toHaveText(["Reply", "Forward", "Copy", "Select", "Info", "Delete"]);
  await shot(page, "menu-other", testInfo);
  // More reactions are the emoji picker's.
  await menu(page).getByTestId("more-reactions").click();
  await page.getByRole("button", { name: "🎉" }).click();
  await expect(row(page, "Are you coming?").getByTestId("reaction")).toHaveText("🎉");
});

test("the keyboard opens the menu, goes through it and comes back", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  const button = row(page, "Yes, around three.").getByRole("button", { name: "Show actions" });
  await button.focus();
  await expect(button).toBeVisible();
  await shot(page, "show-actions", testInfo);
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveAccessibleName("Message actions");
  await expect(item(page, "reply")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(item(page, "delete")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await expect(item(page, "delete")).toBeFocused();
  await page.keyboard.press("Tab");
  const first = menu(page).getByTestId("quick-reaction").first();
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menu(page).getByTestId("quick-reaction").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+Tab");
  await expect(item(page, "reply")).toBeFocused();
  // Nothing behind it can be reached.
  expect(await page.locator("#root").getAttribute("inert")).toBe("");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(button).toBeFocused();
  expect(await page.locator("#root").getAttribute("inert")).toBeNull();
});

test("a finger that holds opens the menu, and one that moves does not", async ({ page }) => {
  await open(page);
  await write(page);
  const bubble = row(page, "Yes, around three.").getByTestId("bubble");
  const box = await bubble.boundingBox();
  const at = { pointerType: "touch", isPrimary: true, clientX: (box?.x ?? 0) + 20, clientY: (box?.y ?? 0) + 10, bubbles: true };
  await bubble.dispatchEvent("pointerdown", at);
  await bubble.dispatchEvent("pointermove", { ...at, clientY: at.clientY + 30 });
  await page.waitForTimeout(700);
  await expect(menu(page)).toBeHidden();
  await bubble.dispatchEvent("pointerup", at);
  // A tap.
  await bubble.dispatchEvent("pointerdown", at);
  await bubble.dispatchEvent("pointerup", at);
  await page.waitForTimeout(700);
  await expect(menu(page)).toBeHidden();
  await bubble.dispatchEvent("pointerdown", at);
  await expect(menu(page)).toBeVisible();
});

test("a long message is cut, and the menu stays on the screen", async ({ page }, testInfo) => {
  await open(page);
  await write(page, Array.from({ length: 11 }, (_, line) => `Line ${line + 1} of a long story about a walk in the hills that goes on and on.`).join(" "));
  await openMenu(page, rows(page).last());
  await inside(page, menu(page).getByRole("menu"));
  await inside(page, page.getByTestId("action-preview"));
  // Its own place is empty meanwhile, and as large.
  const source = rows(page).last().locator("> .message");
  const more = rows(page).last().locator("> .action-more");
  await expect(source).toHaveCSS("opacity", "0");
  await expect(more).toHaveCSS("opacity", "0");
  await expect(page.getByTestId("action-preview").locator(".message")).toHaveCSS("opacity", "1");
  const box = await source.boundingBox();
  await shot(page, "menu-long", testInfo);
  await page.keyboard.press("Escape");
  await expect(source).toHaveCSS("opacity", "1");
  expect(await source.boundingBox()).toEqual(box);
});

test("the menu closes when its message is deleted", async ({ page }) => {
  await open(page);
  await write(page);
  await openMenu(page, row(page, "Are you coming?"));
  await page.evaluate(() => {
    const id = document.querySelector('[data-testid="action-row"]:has([aria-expanded="true"])')?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    window.fake.removeMessage(window.group, id ?? "");
  });
  await expect(menu(page)).toBeHidden();
  expect(await page.locator("#root").getAttribute("inert")).toBeNull();
});

test("a reply is written in the composer", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await choose(page, row(page, "Are you coming?"), "reply");
  await expect(page.getByTestId("composer-reply")).toContainText("Are you coming?");
  await expect(page.getByTestId("composer-text")).toBeFocused();
  await shot(page, "reply", testInfo);
});

test("a message is edited in the composer, and the draft is there again", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  const text = page.getByTestId("composer-text");
  await text.fill("A draft");
  await choose(page, row(page, "Yes, around three."), "edit");
  await expect(page.getByTestId("composer-edit")).toContainText("Editing message");
  await expect(text).toHaveValue("Yes, around three.");
  await expect(text).toBeFocused();
  const save = page.getByRole("button", { name: "Save edit" });
  await expect(save).toBeDisabled();
  await text.fill("Yes, at four.");
  await shot(page, "edit", testInfo);
  await page.keyboard.press("Escape");
  await expect(text).toHaveValue("A draft");

  await choose(page, row(page, "Yes, around three."), "edit");
  await text.fill("x".repeat(8001));
  await stopped(page, async () => {
    await text.press("Enter");
    await expect(page.getByText("Shorten your message, then send again.")).toBeVisible();
  });
  await text.fill("Yes, at four.");
  await page.evaluate(() => window.fake.fail("editMessage", { code: "InvalidEditTarget" }));
  await stopped(page, async () => {
    await text.press("Enter");
    await expect(page.getByText("Send failed")).toBeVisible();
    await expect(text).toHaveValue("Yes, at four.");
    await shot(page, "edit-failed", testInfo);
  });
  await save.click();
  await expect(page.getByTestId("composer-edit")).toBeHidden();
  await expect(text).toHaveValue("A draft");
  await expect(row(page, "Yes, at four.").getByTestId("edited")).toBeVisible();
});

test("the text of an edit stays when its message is deleted", async ({ page }) => {
  await open(page);
  await write(page);
  await choose(page, row(page, "Yes, around three."), "edit");
  const text = page.getByTestId("composer-text");
  await text.fill("Yes, at four.");
  await choose(page, row(page, "Yes, around three."), "delete");
  await page.getByTestId("delete-for-everyone").click();
  await expect(page.getByText("You deleted this message.")).toBeVisible();
  await page.getByRole("button", { name: "Save edit" }).click();
  await expect(text).toHaveValue("Yes, at four.");
  expect(await page.evaluate(() => window.fake.calls("editMessage"))).toEqual([]);
});

test("what is chosen in the edit before the next frame is typed over", async ({ page }) => {
  // The frame after the edit opened comes only once its whole text is chosen, as it can on a busy machine, between the
  // choosing and the typing.
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => {
      if (document.activeElement instanceof HTMLTextAreaElement) held.push(callback);
      else frame(callback);
      return 0;
    };
    document.addEventListener("selectionchange", () => {
      const field = document.activeElement;
      if (!(field instanceof HTMLTextAreaElement) || field.value === "") return;
      if (field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return;
      for (const callback of held.splice(0)) callback(performance.now());
    });
  });
  await open(page);
  await write(page);
  await choose(page, row(page, "Yes, around three."), "edit");
  const text = page.getByTestId("composer-text");
  await text.fill("Yes, at four.");
  await expect(text).toHaveValue("Yes, at four.");
});

test("the arrow up in an empty composer edits the last own message", async ({ page }) => {
  await open(page);
  await write(page);
  const text = page.getByTestId("composer-text");
  await text.focus();
  await page.keyboard.press("ArrowUp");
  await expect(text).toHaveValue("Yes, around three.");
});

test("the edit history, its pages and its errors", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  const text = page.getByTestId("composer-text");
  for (const version of ["Yes, at four.", "Yes, at five."]) {
    await choose(page, rows(page).last(), "edit");
    await text.fill(version);
    await text.press("Enter");
    await expect(row(page, version)).toBeVisible();
    await expect(page.getByTestId("composer-edit")).toBeHidden();
  }
  await page.evaluate(() => window.fake.fail("messageEditHistory", { code: "AccountWorkerBusy" }));
  // The menu has no history (#988): the word in the bubble opens it.
  await openMenu(page, rows(page).last());
  await expect(menu(page).getByRole("menuitem")).not.toContainText(["View edit history"]);
  await page.keyboard.press("Escape");
  await rows(page).last().getByTestId("edited").click();
  const sheet = page.getByTestId("edit-history");
  await expect(sheet.getByText("Couldn’t load edit history")).toBeVisible();
  await shot(page, "history-failed", testInfo);
  await sheet.getByRole("button", { name: "Retry" }).click();
  await expect(sheet.getByTestId("version")).toHaveCount(2);
  await expect(sheet.getByTestId("version").first()).toContainText("Current");
  await expect(sheet.getByTestId("version").first()).toContainText("Yes, at five.");
  await expect(sheet.getByTestId("version").last()).toContainText("Version 1");
  await shot(page, "history", testInfo);
  await page.keyboard.press("Escape");
  // The same from the word in the bubble; a second page comes when it is asked for.
  await page.evaluate(() => {
    const { messageEditHistory } = window.fake.commands;
    window.fake.commands.messageEditHistory = (scope, group, id, at, before) => messageEditHistory(scope, group, id, at, before, 1);
  });
  await rows(page).last().getByTestId("edited").click();
  await expect(sheet.getByTestId("version")).toHaveCount(1);
  await sheet.getByRole("button", { name: "Load more" }).click();
  await expect(sheet.getByTestId("version")).toHaveCount(2);
  await expect(sheet.getByRole("button", { name: "Load more" })).toBeHidden();
});

test("the edit history while it loads", async ({ page }, testInfo) => {
  await open(page, "&hold=messageEditHistory");
  await write(page);
  await choose(page, rows(page).last(), "edit");
  await page.getByTestId("composer-text").fill("Changed");
  await page.getByTestId("composer-text").press("Enter");
  await rows(page).last().getByTestId("edited").click();
  await expect(page.getByTestId("edit-history").getByText("Loading…")).toBeVisible();
  await shot(page, "history-loading", testInfo);
});

test("a message is deleted for the user only, and stays so", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await choose(page, row(page, "Are you coming?"), "delete");
  const dialog = page.getByRole("dialog", { name: "Delete message?" });
  await expect(dialog.getByTestId("delete-for-me")).toHaveText("DeleteThis removes it from this device only.");
  await expect(dialog.getByTestId("delete-for-everyone")).toBeHidden();
  await expect(dialog.getByTestId("delete-cancel")).toBeVisible();
  await shot(page, "delete-for-me", testInfo);
  await dialog.getByTestId("delete-for-me").click();
  await expect(row(page, "Are you coming?")).toHaveCount(0);
  expect(await page.evaluate(() => window.fake.calls("deleteMessage"))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("messages.hiddenMessageIdsByConversation"))).toContain("[");
});

test("an own message is deleted for everyone, and stays when that fails", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await page.evaluate(() => window.fake.fail("deleteMessage", { code: "AccountWorkerBusy" }));
  await choose(page, row(page, "Yes, around three."), "delete");
  await expect(page.getByTestId("delete-message").locator("button.ui-row")).toHaveText([
    "Delete for everyone",
    "Delete for me",
    "Cancel",
  ]);
  await shot(page, "delete-own", testInfo);
  await page.getByTestId("delete-for-everyone").click();
  await expect(page.getByText("Couldn't delete message")).toBeVisible();
  await expect(row(page, "Yes, around three.")).toBeVisible();
  await shot(page, "delete-failed", testInfo);
  await choose(page, row(page, "Yes, around three."), "delete");
  await page.getByTestId("delete-for-everyone").click();
  await expect(page.getByText("You deleted this message.")).toBeVisible();
  // It has no menu any more.
  await expect(page.getByTestId("message").last().locator("..").getByTestId("show-actions")).toHaveCount(0);
});

test("an admin deletes another's message in a group", async ({ page }, testInfo) => {
  await open(page, "", "Neighbours");
  await write(page);
  await choose(page, row(page, "Are you coming?"), "delete");
  await expect(page.getByTestId("delete-for-me")).toBeVisible();
  await shot(page, "delete-admin", testInfo);
  await page.getByTestId("delete-for-everyone").click();
  await expect(page.getByText("This message was deleted by an admin.")).toBeVisible();
});

test("reactions, and everybody who reacted", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  const message = row(page, "Are you coming?");
  await openMenu(page, message);
  await menu(page).getByRole("button", { name: "React with ❤️" }).click();
  // One reaction is its emoji alone; the accessible name still says how many.
  await expect(message.getByTestId("reaction")).toHaveText("❤️");
  await expect(message.getByTestId("reaction")).toHaveAccessibleName("❤️, 1 reaction");
  await expect(message.getByTestId("reaction")).toHaveAttribute("aria-pressed", "true");
  await openMenu(page, message);
  await expect(menu(page).getByRole("button", { name: "React with ❤️" })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "menu-reacted", testInfo);
  await menu(page).getByRole("button", { name: "React with 🙏" }).click();
  await expect(message.getByTestId("reaction")).toHaveCount(2);
  // Taking one back would take both back.
  await message.getByTestId("reaction").first().click();
  const sheet = page.getByRole("dialog", { name: "Reactions" });
  await expect(sheet.getByTestId("reactor")).toHaveCount(1);
  await expect(sheet.getByTestId("reactor")).toContainText("You");
  await expect(sheet.getByTestId("reaction-filter")).toHaveCount(3);
  await shot(page, "reactions-own", testInfo);
  await sheet.getByRole("button", { name: "Remove all my reactions" }).click();
  await expect(sheet).toBeHidden();
  await expect(message.getByTestId("reaction")).toHaveCount(0);
});

test("who reacted, by emoji", async ({ page }, testInfo) => {
  await open(page);
  const message = rows(page).filter({ has: page.getByTestId("reaction") });
  await message.getByTestId("reaction").click({ button: "right" });
  const sheet = page.getByRole("dialog", { name: "Reactions" });
  await expect(sheet.getByTestId("reactor")).toHaveCount(2);
  await expect(sheet.getByTestId("reactor").first()).toContainText("You");
  await expect(sheet.getByTestId("reaction-filter").nth(1)).toHaveAttribute("aria-pressed", "true");
  await sheet.getByTestId("reaction-filter").first().click();
  await expect(sheet.getByTestId("reaction-filter").first()).toHaveAttribute("aria-pressed", "true");
  await fits(page);
  await shot(page, "reactions", testInfo);
  // A change that cannot be read keeps the list.
  const received = await page.evaluate(() => {
    const { messageReactions } = window.fake.commands;
    window.fake.commands.messageReactions = async () => ({ status: "error", error: { code: "AccountWorkerBusy" } });
    window.release = () => {
      window.fake.commands.messageReactions = messageReactions;
    };
    return window.fake.receiveMessage(window.group, "Another");
  });
  // That it is marked as read changes the conversation once more.
  await expect.poll(() => page.evaluate(() => window.fake.calls("markTimelineMessageRead").map((call) => call[2]))).toContain(received);
  await expect(sheet.getByText("Couldn’t refresh reactions.")).toBeVisible();
  await expect(sheet.getByTestId("reactor")).toHaveCount(2);
  await shot(page, "reactions-stale", testInfo);
  await sheet.getByTestId("reactions-retry").evaluate((button: HTMLElement) => {
    window.release();
    button.click();
  });
  await expect(sheet.getByText("Couldn’t refresh reactions.")).toBeHidden();
  await page.keyboard.press("Escape");
  // The keyboard has a button for it.
  const who = message.getByRole("button", { name: "Show who reacted" });
  await who.focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  // A press takes the only own one back.
  await message.getByTestId("reaction").click();
  await expect(message.getByTestId("reaction")).toHaveText("👍");
  await expect(message.getByTestId("reaction")).toHaveAccessibleName("👍, 1 reaction");
});

// #435, ReactionPills.kt: a single reaction is its emoji alone, more show their count.
test("one reaction shows no count, two do", async ({ page }, testInfo) => {
  await open(page);
  const counted = rows(page).filter({ has: page.getByTestId("reaction") });
  await expect(counted.getByTestId("reaction")).toHaveText("👍 2");
  await expect(counted.getByTestId("reaction")).toHaveAccessibleName("👍, 2 reactions");
  await write(page);
  const message = row(page, "Are you coming?");
  await openMenu(page, message);
  await menu(page).getByRole("button", { name: "React with ❤️" }).click();
  await expect(message.getByTestId("reaction")).toHaveText("❤️");
  await expect(message.getByTestId("reaction")).toHaveAccessibleName("❤️, 1 reaction");
  await openMenu(page, row(page, "Yes, around three."));
  await menu(page).getByRole("button", { name: "React with 😂" }).click();
  await expect(row(page, "Yes, around three.").getByTestId("reaction")).toHaveText("😂");
  await page.screenshot({ path: `evidence/435/reactions-${testInfo.project.name}.png` });
});

test("reactions that load, that cannot be read, and none",async ({ page }, testInfo) => {
  const incomplete = () =>
    page.evaluate(() => {
      const [, ana] = window.people;
      window.fake.receiveEvent(window.group, {
        timeline: { sender: ana, plaintext: "Many" },
        references: {
          reactions: {
            totalCount: 9,
            totalKinds: 2,
            omittedKinds: 1,
            items: [{ emoji: "👍", count: 8, reactors: [ana ?? ""], viewerReacted: false, reactionMessageIdHex: null }],
          },
        },
      });
    });
  const sheet = page.getByRole("dialog", { name: "Reactions" });
  const openSheet = () => rows(page).last().getByTestId("who-reacted").click();
  await open(page, "&hold=messageReactions");
  await incomplete();
  await openSheet();
  await expect(sheet.getByText("Loading…")).toBeVisible();
  await shot(page, "reactions-loading", testInfo);

  await open(page, "&fail=messageReactions:StorageBusy");
  await incomplete();
  await openSheet();
  await expect(sheet.getByText("Couldn’t load reactions")).toBeVisible();
  await shot(page, "reactions-failed", testInfo);

  await open(page);
  await incomplete();
  await page.evaluate(() => {
    window.fake.commands.messageReactions = async () => ({ status: "ok", data: [] });
  });
  await openSheet();
  await expect(sheet.getByRole("heading", { name: "No reactions" })).toBeVisible();
  await shot(page, "reactions-empty", testInfo);
});

test("a message is copied", async ({ page }) => {
  await open(page);
  await write(page);
  await emptyClipboard(page);
  await stopped(page, async () => {
    await choose(page, row(page, "Are you coming?"), "copy");
    await expect(page.getByText("Copied")).toBeVisible();
  });
  // It says so once it was copied.
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Are you coming?");
});

test("what is known of a message", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await choose(page, row(page, "Yes, around three."), "info");
  const sheet = page.getByRole("dialog", { name: "Message info" });
  await expect(sheet.getByTestId("info-sent")).toContainText(/^Sent.*2026/);
  await expect(sheet.getByTestId("info-received")).toContainText(/^Received/);
  await expect(sheet.getByTestId("info-disappears")).toHaveCount(0);
  await expect(sheet.getByTestId("info-encrypted")).toHaveText("End-to-end encryptedOnly people in this chat can read it.");
  await expect(sheet).not.toContainText("npub1");
  await fits(page);
  await shot(page, "info", testInfo);
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    const [self] = window.people;
    const now = Date.UTC(2026, 2, 2, 9, 30) / 1000;
    window.fake.receiveEvent(window.group, {
      timeline: {
        sender: self,
        direction: "sent",
        plaintext: "Gone soon",
        sourceMessageIdHex: null,
        invalidationStatus: "local_publish_failed",
        receivedAt: 0,
        retentionSeconds: 600,
        retentionExpiresAt: now + 300,
      },
    });
  });
  await choose(page, row(page, "Gone soon"), "info");
  // What is not known is left out.
  await expect(sheet.getByTestId("info-received")).toHaveCount(0);
  await expect(sheet).not.toContainText("Unknown");
  await expect(sheet.getByTestId("info-disappears")).toHaveText("Disappearsin 5 minutes");
  await shot(page, "info-expires", testInfo);
});

test("several messages are chosen, copied and deleted", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await write(page, "And later.", "Sure?");
  await choose(page, row(page, "Yes, around three."), "select");
  const bar = page.getByTestId("selection-bar");
  await expect(bar).toContainText("1 selected");
  await expect(page.getByTestId("composer")).toBeHidden();
  const box = (text: string) => page.getByRole("checkbox", { name: new RegExp(`message: ${text}`) });
  await expect(box("Yes, around three")).toBeChecked();
  await box("Sure").click();
  await expect(bar).toContainText("2 selected");
  // Another's message cannot be deleted for everyone here.
  await expect(bar.getByTestId("selection-delete")).toBeDisabled();
  await fits(page);
  await shot(page, "select", testInfo);
  await emptyClipboard(page);
  await bar.getByTestId("selection-copy").click();
  await expect(bar).toBeHidden();
  await clipboard(page).toBe("Yes, around three.\n\nSure?");

  await choose(page, row(page, "Yes, around three."), "select");
  // The whole row can be pressed.
  await page.getByTestId("message").last().click({ force: true });
  await expect(bar).toContainText("2 selected");
  await bar.getByTestId("selection-delete").click();
  const dialog = page.getByRole("alertdialog", { name: "Delete 2 selected messages?" });
  await shot(page, "select-delete", testInfo);
  await page.evaluate(() => {
    const gate = window.fake.hold("deleteMessage");
    window.release = () => gate.release();
  });
  await dialog.getByTestId("confirm").click();
  await expect(bar.locator(".action-busy")).toBeVisible();
  await page.evaluate(() => window.release());
  await expect(bar).toBeHidden();
  await expect(page.getByText("You deleted this message.")).toHaveCount(2);
});

test("choosing messages ends with Escape, and a message that goes is chosen no more", async ({ page }, testInfo) => {
  await open(page);
  await write(page);
  await choose(page, row(page, "Are you coming?"), "select");
  const bar = page.getByTestId("selection-bar");
  await expect(bar).toBeFocused();
  await page.evaluate(() => {
    const id = document.querySelector('[aria-checked="true"]')?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    window.fake.removeMessage(window.group, id ?? "");
  });
  await expect(bar).toContainText("0 selected");
  await expect(bar.getByTestId("selection-copy")).toBeDisabled();
  await shot(page, "select-none", testInfo);
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(page.getByTestId("composer")).toBeVisible();
});

test("a message that was not sent is tried again or discarded", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => window.fake.failNextSend());
  await page.getByTestId("composer-text").fill("Refused");
  await page.getByTestId("composer-text").press("Enter");
  await expect(row(page, "Refused").getByTestId("failed-notice")).toBeVisible();
  await openMenu(page, row(page, "Refused"));
  await expect(menu(page).getByRole("menuitem").first()).toHaveText("Retry send");
  await expect(item(page, "edit")).toHaveCount(0);
  await shot(page, "menu-failed", testInfo);
  await item(page, "delete").click();
  await expect(page.getByRole("dialog", { name: "Message not sent" })).toBeVisible();
  await page.getByTestId("failed-discard").click();
  await expect(row(page, "Refused")).toHaveCount(0);
});

// whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (discardDurableFailedSend, `.notFailedSend`): delivered
// meanwhile, the Delete stays the delete for the user only that it was, without a warning.
test("a message delivered before its Delete is deleted for the user only", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.fake.failNextSend();
    window.fake.commands.discardFailedSend = async () => ({
      status: "ok",
      data: { outcome: "notFailedSend", mediaCiphertextSha256: [], erasurePending: false },
    });
  });
  await page.getByTestId("composer-text").fill("Refused");
  await page.getByTestId("composer-text").press("Enter");
  await expect(row(page, "Refused").getByTestId("failed-notice")).toBeVisible();
  await openMenu(page, row(page, "Refused"));
  await item(page, "delete").click();
  await page.getByTestId("failed-discard").click();
  await expect(row(page, "Refused")).toHaveCount(0);
  await expect(page.getByTestId("toast")).toHaveCount(0);
  // Here only: nothing was deleted for the others.
  await expect.poll(() => page.evaluate(() => window.fake.calls("deleteMessage").length)).toBe(0);
});

test("a chat that was left has only what needs no sending", async ({ page }, testInfo) => {
  await open(page, "", "Running group");
  await openMenu(page, rows(page).first());
  await expect(menu(page).getByRole("menuitem")).toHaveText(["Forward", "Copy", "Select", "Info", "Delete"]);
  await expect(menu(page).getByTestId("quick-reaction")).toHaveCount(0);
  await shot(page, "menu-left", testInfo);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();

  // Nothing can be deleted for everyone, not even what is the user's own.
  const own = page.locator(".action-row-own");
  await choose(page, own.last(), "delete");
  const dialog = page.getByRole("dialog", { name: "Delete message?" });
  await expect(dialog.getByTestId("delete-for-me")).toContainText("This removes it from this device only.");
  await expect(dialog.getByTestId("delete-for-everyone")).toHaveCount(0);
  await shot(page, "delete-left", testInfo);
  await dialog.getByTestId("delete-cancel").click();

  await choose(page, own.last(), "select");
  const bar = page.getByTestId("selection-bar");
  await expect(bar).toContainText("1 selected");
  await expect(bar.getByTestId("selection-copy")).toBeEnabled();
  await expect(bar.getByTestId("selection-delete")).toBeDisabled();
});

test("a selection copies what its media is called", async ({ page }) => {
  await open(page);
  await write(page);
  await page.evaluate(() => {
    const [, ana] = window.people;
    window.fake.receiveEvent(window.group, {
      timeline: {
        sender: ana,
        plaintext: "",
        media: [{ type: "accepted", attachmentIndex: 0, reference: { fileName: "shopping.pdf" } as never }],
      },
    });
  });
  const media = rows(page).last();
  // It has no text of its own to copy from the menu.
  await openMenu(page, media);
  await expect(item(page, "copy")).toHaveCount(0);
  await item(page, "select").click();
  const bar = page.getByTestId("selection-bar");
  await expect(bar.getByTestId("selection-copy")).toBeEnabled();
  await page.getByRole("checkbox", { name: /message: Yes, around three/ }).click();
  await expect(bar).toContainText("2 selected");
  await emptyClipboard(page);
  await bar.getByTestId("selection-copy").click();
  await expect(bar).toBeHidden();
  await clipboard(page).toBe("Yes, around three.\n\n📎 shopping.pdf");
});

test("the button of a message shows under the mouse", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "a phone has no mouse");
  await open(page);
  await write(page);
  const message = row(page, "Are you coming?");
  await message.hover();
  await expect(message.locator(".action-more")).toHaveCSS("opacity", "1");
  await shot(page, "hover", testInfo);
  await message.getByTestId("show-actions").click();
  await expect(menu(page)).toBeVisible();
});
