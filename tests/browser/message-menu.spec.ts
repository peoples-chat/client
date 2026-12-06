// SPDX-License-Identifier: AGPL-3.0-only
// #988: the message menu, its reactions, the delete sheet and message info as boards 1.5.3 and 1.5.8 draw them (5.2.18–5.2.22).
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

declare global {
  interface Window {
    people: string[];
  }
}

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/988/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const rows = (page: Page) => page.getByTestId("action-row");
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const menu = (page: Page) => page.getByTestId("action-menu");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function open(page: Page, chat = "Book club", search = "") {
  await page.goto(`/tests/browser/actions/index.html?chat=${encodeURIComponent(chat)}${search}`);
  await page.getByTestId("open-chat").click();
  await expect(rows(page).last()).toBeInViewport();
}

/** One of another's, and one of the user's own after it. */
async function write(page: Page, own: string, other: string, change: Record<string, unknown> = {}) {
  await page.evaluate(
    ([mine, theirs, more]) => {
      const [self, ana] = window.people;
      const tokens = (content: string) => ({
        blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content }] }],
        truncated: false,
        blankLinesBefore: [0],
      });
      window.fake.receiveEvent(window.group, { timeline: { sender: ana, plaintext: theirs, contentTokens: tokens(theirs) } });
      window.fake.receiveEvent(window.group, {
        timeline: { sender: self, direction: "sent", plaintext: mine, contentTokens: tokens(mine), ...more },
      });
    },
    [own, other, change] as const,
  );
  await expect(row(page, own)).toBeInViewport();
}

async function openMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test("the menu is Reply, Forward, Copy, Edit, Select, Info, Delete under the design's six reactions", async ({ page }, testInfo) => {
  await open(page, "Book club", "&picker");
  await write(page, "Yes, around three. I will bring the spare radio.", "Storm warning for tonight. Are you still coming by tomorrow?");
  await openMenu(page, row(page, "Yes, around three."));
  await expect(menu(page).getByRole("menuitem")).toHaveText(["Reply", "Forward", "Copy", "Edit", "Select", "Info", "Delete"]);
  await expect(menu(page).getByTestId("quick-reaction")).toHaveText(["❤️", "👍", "😂", "😮", "😢", "🙏"]);
  await expect(menu(page).getByTestId("more-reactions")).toBeVisible();
  await fits(page);
  await shot(page, "menu-own", testInfo);
});

test("an edited message has no history in its menu: the Edited label opens it", async ({ page }, testInfo) => {
  await open(page);
  await write(page, "Yes, at four.", "When?", { edit: { editCount: 1, latestEditMessageIdHex: "22".repeat(32), editedAt: 1 } });
  await openMenu(page, row(page, "Yes, at four."));
  await expect(menu(page).getByRole("menuitem")).toHaveText(["Reply", "Forward", "Copy", "Edit", "Select", "Info", "Delete"]);
  await page.keyboard.press("Escape");
  await row(page, "Yes, at four.").getByTestId("edited").click();
  await expect(page.getByTestId("edit-history")).toBeVisible();
  await shot(page, "edit-history", testInfo);
});

test("Delete is a sheet with rows: both ways for an own message, one for another's", async ({ page }, testInfo) => {
  await open(page);
  await write(page, "Yes, around three.", "Are you coming?");
  await openMenu(page, row(page, "Yes, around three."));
  await menu(page).getByTestId("action-delete").click();
  const sheet = page.getByRole("dialog", { name: "Delete message?" });
  await expect(sheet.locator("button.ui-row")).toHaveText(["Delete for everyone", "Delete for me", "Cancel"]);
  // No paragraph above the rows.
  await expect(sheet.locator("p")).toHaveCount(0);
  await fits(page);
  await shot(page, "delete-own", testInfo);
  await sheet.getByTestId("delete-cancel").click();
  await expect(sheet).toBeHidden();

  await openMenu(page, row(page, "Are you coming?"));
  await menu(page).getByTestId("action-delete").click();
  await expect(sheet.locator("button.ui-row")).toHaveText(["DeleteThis removes it from this device only.", "Cancel"]);
  await shot(page, "delete-other", testInfo);
  await sheet.getByTestId("delete-for-me").click();
  await expect(row(page, "Are you coming?")).toHaveCount(0);
  expect(await page.evaluate(() => window.fake.calls("deleteMessage"))).toEqual([]);
});

test("Message info shows the bubble, Sent, Received, when it disappears and who can read it", async ({ page }, testInfo) => {
  await open(page);
  const now = Date.UTC(2026, 2, 2, 9, 30) / 1000;
  await page.evaluate((at) => {
    const [, ana] = window.people;
    const content = "The mast is finally up.";
    window.fake.receiveEvent(window.group, {
      timeline: {
        sender: ana,
        plaintext: content,
        contentTokens: { blocks: [{ type: "paragraph", inlines: [{ type: "text", content }] }], truncated: false, blankLinesBefore: [0] },
        timelineAt: at - 120,
        receivedAt: at - 60,
        retentionSeconds: 7 * 86_400,
        retentionExpiresAt: at + 6 * 86_400 + 3600,
      },
    });
  }, now);
  await openMenu(page, row(page, "The mast is finally up."));
  await menu(page).getByTestId("action-info").click();
  const sheet = page.getByRole("dialog", { name: "Message info" });
  await expect(sheet.getByTestId("message")).toContainText("The mast is finally up.");
  await expect(sheet.getByTestId("info-sent")).toHaveText("SentMarch 2, 2026 at 9:28:00 AM");
  await expect(sheet.getByTestId("info-received")).toHaveText("ReceivedMarch 2, 2026 at 9:29:00 AM");
  await expect(sheet.getByTestId("info-disappears")).toHaveText("Disappearsin 6 days");
  await expect(sheet.getByTestId("info-encrypted")).toHaveText("End-to-end encryptedOnly people in this chat can read it.");
  await expect(sheet).not.toContainText("npub1");
  await expect(sheet).not.toContainText("Unknown");
  await expect(sheet).not.toContainText("Status");
  await fits(page);
  await shot(page, "info", testInfo);
});

test("in the app, Report comes after Info and before Delete, and Block is not there (5.2.s)", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  const message = page.getByTestId("timeline-row").filter({ hasText: "The next one is on Friday" });
  await expect(message).toBeInViewport();
  await openMenu(page, message);
  const ids = await menu(page)
    .getByRole("menuitem")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid")));
  const order = ["action-reply", "action-copy", "action-select", "action-info", "action-report", "action-delete"];
  expect(ids.filter((id) => order.includes(id ?? ""))).toEqual(order);
  expect(ids).not.toContain("action-block");
  expect(ids.at(-1)).toBe("action-delete");
  await fits(page);
  await shot(page, "menu-other-group", testInfo);
});
