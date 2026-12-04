// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

declare global {
  interface Window {
    people: string[];
    chats: Record<string, string>;
    reported: string;
    reportedMessages: string[];
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/244/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

const goto = (page: Page, search = "") => page.goto(`/tests/browser/safety/index.html?${search}`);
type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);
const toast = (page: Page) => page.getByTestId("toast");
const hold = (page: Page, name: Command) =>
  page.evaluate((command) => Object.assign(window, { gate: window.fake.hold(command) }), name);
const release = (page: Page) => page.evaluate(() => (window as unknown as { gate: { release(): void } }).gate.release());

async function openBlocked(page: Page, testInfo: TestInfo, search = "") {
  await goto(page, search);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  // Blocked is Privacy's first row (#1005).
  await page.getByTestId("settings-privacy").click();
  await page.getByTestId("settings-blocked").click();
  await expect(page.getByTestId("page-blocked")).toBeVisible();
}

const rows = (page: Page) => page.getByTestId("action-row");
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const menu = (page: Page) => page.getByTestId("action-menu");
const item = (page: Page, id: string) => menu(page).getByTestId(`action-${id}`);

async function openChat(page: Page, title: string) {
  await page.getByTestId("chats").getByText(title, { exact: true }).click();
  await expect(rows(page).last()).toBeInViewport();
}

/** Somebody else writes in the chat; their message is the last one. */
async function receive(page: Page, title: string, text: string) {
  await page.evaluate(
    ([chat = "", plaintext = ""]) => window.fake.receiveMessage(window.chats[chat] ?? "", plaintext),
    [title, text],
  );
  await expect(row(page, text)).toBeInViewport();
  return row(page, text);
}

async function openMenu(page: Page, message: Locator) {
  await message.getByTestId("bubble").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test.describe("the blocked people", () => {
  test("a list, unblocking, and an empty list", async ({ page }, testInfo) => {
    await openBlocked(page, testInfo, "blocked=2");
    const list = page.getByTestId("blocked-row");
    await expect(list).toHaveCount(2);
    await expect(page.getByTestId("page-blocked")).toContainText(
      "Blocking hides this person’s messages and prevents sending to them in direct chats. Existing history is retained.",
    );
    await fits(page);
    await shot(page, "blocked", testInfo);

    // Unblock asks first; Cancel changes nothing.
    await list.first().getByTestId("unblock").click();
    const dialog = page.getByTestId("block-dialog");
    await expect(dialog).toContainText("Unblock this user?");
    await expect(dialog).toContainText("Their messages will appear again and you'll be able to send to them.");
    await fits(page);
    await shot(page, "unblock-question", testInfo);
    await dialog.getByTestId("cancel").click();
    await expect(list).toHaveCount(2);
    expect(await calls(page, "unblockUser")).toEqual([]);

    // While it publishes, the row says so, and nothing else can change.
    await hold(page, "unblockUser");
    await list.first().getByTestId("unblock").click();
    await page.getByTestId("unblock-confirm").click();
    await expect(list.first()).toContainText("Unblocking user…");
    await expect(list.nth(1).getByTestId("unblock")).toBeDisabled();
    await shot(page, "unblocking", testInfo);
    await release(page);
    await expect(list).toHaveCount(1);

    await list.first().getByTestId("unblock").click();
    await page.getByTestId("unblock-confirm").click();
    await expect(page.getByTestId("no-blocked")).toHaveText("No blocked users");
    await fits(page);
    await shot(page, "blocked-empty", testInfo);
  });

  test("a row opens the person's profile, by the keyboard too", async ({ page }, testInfo) => {
    await openBlocked(page, testInfo, "blocked=1");
    await expect(page.getByTestId("unblock")).toHaveAccessibleName(/^Unblock \S/);
    await page.getByTestId("blocked-person").focus();
    await page.keyboard.press("Enter");
    const profile = page.getByTestId("profile-sheet");
    await expect(profile.getByTestId("block-toggle")).toHaveText("Unblock");
  });

  test("loading, and a list that cannot be read", async ({ page }, testInfo) => {
    await openBlocked(page, testInfo, "hold=openBlockedUsers");
    await expect(page.getByTestId("page-blocked").getByRole("status")).toBeVisible();
    await shot(page, "blocked-loading", testInfo);

    await openBlocked(page, testInfo, "refuse=openBlockedUsers");
    await expect(page.getByTestId("block-error")).toBeVisible();
    await expect(page.getByTestId("block-retry")).toBeEnabled();
    await fits(page);
    await shot(page, "blocked-failed", testInfo);
  });
});

test.describe("blocking from a profile", () => {
  test("Block asks first, and then Unblock is offered", async ({ page }, testInfo) => {
    await goto(page, "person=1");
    const profile = page.getByTestId("profile-sheet");
    await expect(profile.getByTestId("block-toggle")).toBeEnabled();
    await expect(profile).toContainText("Existing history is retained.");
    await fits(page);
    await shot(page, "profile-block", testInfo);

    await profile.getByTestId("block-toggle").click();
    const dialog = page.getByTestId("block-dialog");
    await expect(dialog).toContainText("Block this user?");
    await expect(dialog).toContainText("You won't see their messages.");
    // Without a team there is nothing to report to.
    await expect(dialog.getByTestId("block-and-report")).toHaveCount(0);
    await dialog.getByTestId("block-confirm").click();
    await expect(profile.getByTestId("block-toggle")).toHaveText("Unblock");
    expect(await calls(page, "blockUser")).toHaveLength(1);
    expect(await calls(page, "submitModerationReport")).toEqual([]);
  });

  test("Block and Report reports once the block is confirmed", async ({ page }, testInfo) => {
    await goto(page, "person=1&team");
    const profile = page.getByTestId("profile-sheet");
    await profile.getByTestId("block-toggle").click();
    const dialog = page.getByTestId("block-dialog");
    await expect(dialog).toContainText("Block and Report also notifies the peoples.chat team.");
    await fits(page);
    await shot(page, "block-question", testInfo);
    await dialog.getByTestId("block-and-report").click();
    await expect(toast(page)).toContainText("Report submitted");
    await expect(toast(page)).toContainText("Sent to the peoples.chat team.");
    const person = await page.evaluate(() => window.people[1]);
    expect((await calls(page, "submitModerationReport")).map((call) => call.slice(1))).toEqual([
      [person, "other", "", "blockAndReport"],
    ]);
    await expect(profile.getByTestId("block-toggle")).toHaveText("Unblock");
  });

  test("a block that was not confirmed is tried again, and only that", async ({ page }, testInfo) => {
    await goto(page, "person=1&team");
    await page.evaluate(() => window.fake.fail("blockUser", { code: "BlockPublicationUncertain" }));
    const profile = page.getByTestId("profile-sheet");
    await profile.getByTestId("block-toggle").click();
    await page.getByTestId("block-and-report").click();
    await expect(profile.getByTestId("block-error")).toContainText(
      "The block-list update could not be confirmed. Retry the same change to check its status.",
    );
    await expect(toast(page)).toContainText("Couldn't block user");
    // No other change meanwhile, and no report yet.
    await expect(profile.getByTestId("block-toggle")).toBeDisabled();
    expect(await calls(page, "submitModerationReport")).toEqual([]);
    await fits(page);
    await shot(page, "block-uncertain", testInfo);

    await profile.getByTestId("block-retry").click();
    await expect(profile.getByTestId("block-toggle")).toHaveText("Unblock");
    await expect(profile.getByTestId("block-error")).toHaveCount(0);
    // The report waited for the block.
    expect(await calls(page, "submitModerationReport")).toHaveLength(1);
  });
});

test.describe("a message's Report and Block", () => {
  test("in a group: the menu, the sheet, and the report", async ({ page }, testInfo) => {
    await goto(page);
    await openChat(page, "Neighbours");
    const message = await receive(page, "Neighbours", "Cheap watches, today only");
    await openMenu(page, message);
    await expect(item(page, "report")).toBeVisible();
    await expect(item(page, "block")).toBeVisible();
    await shot(page, "message-menu", testInfo);
    await item(page, "report").click();

    const sheet = page.getByTestId("report-sheet");
    await expect(sheet.getByRole("radio", { name: "Spam" })).toHaveAttribute("aria-checked", "true");
    await expect(sheet).toContainText("Group members can read your report and explanation.");
    // Without a team there is no copy to send.
    await expect(sheet.getByTestId("report-to-team")).toHaveCount(0);
    // By the keyboard: the reasons are one stop, moved by the arrows.
    await sheet.getByRole("radio", { name: "Spam" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(sheet.getByRole("radio", { name: "Nudity" })).toHaveAttribute("aria-checked", "true");
    // An explanation is cut at 1,000 characters.
    const field = sheet.getByRole("textbox", { name: "Explanation (optional)" });
    await field.fill("x".repeat(1005));
    await expect(field).toHaveValue("x".repeat(1000));
    await field.fill("Sends this to every group.");
    await fits(page);
    await shot(page, "report-sheet", testInfo);

    await sheet.getByTestId("report-submit").click();
    await expect(sheet).toBeHidden();
    await expect(toast(page)).toContainText("Report submitted");
    await expect(toast(page)).toContainText("Sent to the group.");
    const [call] = await calls(page, "reportMessage");
    expect(call?.slice(3)).toEqual(["nudity", "Sends this to every group."]);
  });

  test("with a team, the copy goes too, and a failed copy is sent again alone", async ({ page }, testInfo) => {
    await goto(page, "team");
    await openChat(page, "Neighbours");
    const message = await receive(page, "Neighbours", "Cheap watches, today only");
    await openMenu(page, message);
    await item(page, "report").click();
    const sheet = page.getByTestId("report-sheet");
    await expect(sheet.getByTestId("report-to-team")).toHaveAttribute("aria-checked", "true");
    await expect(sheet).toContainText("sent privately to the peoples.chat team");
    await fits(page);
    await shot(page, "report-sheet-team", testInfo);

    await page.evaluate(() => window.fake.fail("submitModerationReport", { code: "ModerationReportRateLimited" }));
    await sheet.getByTestId("report-submit").click();
    await expect(sheet.getByTestId("report-error")).toHaveText(
      "Sent to the group. The copy to peoples.chat couldn't be sent. Try again.",
    );
    // What the group has, stays as it is.
    await expect(sheet.getByRole("radio", { name: "Spam" })).toBeDisabled();
    await expect(sheet.getByTestId("report-to-team")).toBeDisabled();
    await shot(page, "report-team-failed", testInfo);

    await sheet.getByTestId("report-submit").click();
    await expect(sheet).toBeHidden();
    await expect(toast(page)).toContainText("Sent to the group. Sent to the peoples.chat team.");
    expect(await calls(page, "reportMessage")).toHaveLength(1);
    expect(await calls(page, "submitModerationReport")).toHaveLength(2);
  });

  test("a direct chat reports only to the team, and own messages have neither", async ({ page }) => {
    await goto(page);
    await openChat(page, "Ana");
    const message = await receive(page, "Ana", "Did you get my parcel?");
    await openMenu(page, message);
    // No team, and no group to report to.
    await expect(item(page, "report")).toHaveCount(0);
    await expect(item(page, "block")).toBeVisible();
    await page.keyboard.press("Escape");

    await goto(page, "team");
    await openChat(page, "Ana");
    await openMenu(page, await receive(page, "Ana", "Did you get my parcel?"));
    await item(page, "report").click();
    const sheet = page.getByTestId("report-sheet");
    await expect(sheet).not.toContainText("Group members can read");
    await expect(sheet.getByTestId("report-to-team")).toHaveCount(0);
    await expect(sheet).toContainText("sent privately to the peoples.chat team");
    await page.keyboard.press("Escape");

    await page.getByTestId("composer-text").fill("On my way");
    await page.getByTestId("composer-send").click();
    await openMenu(page, row(page, "On my way"));
    await expect(item(page, "report")).toHaveCount(0);
    await expect(item(page, "block")).toHaveCount(0);
  });

  test("Block from a message", async ({ page }, testInfo) => {
    await goto(page);
    await openChat(page, "Neighbours");
    const message = await receive(page, "Neighbours", "Cheap watches, today only");
    await openMenu(page, message);
    await item(page, "block").click();
    await expect(page.getByTestId("block-dialog")).toContainText("Block this user?");
    await page.getByTestId("block-confirm").click();
    await expect.poll(() => calls(page, "blockUser")).toHaveLength(1);
    // Somebody blocked is offered no Block.
    await openMenu(page, rows(page).last());
    await expect(item(page, "block")).toHaveCount(0);
    void testInfo;
  });
});

test.describe("a group's reports", () => {
  const openReports = async (page: Page, search: string) => {
    await goto(page, search);
    await openChat(page, "Neighbours");
    await page.getByTestId("open-reports").click();
    await expect(page.getByTestId("group-reports")).toBeVisible();
  };

  test("reviewing: Dismiss, and Delete after a question", async ({ page }, testInfo) => {
    await openReports(page, "reports=3");
    const reports = page.getByTestId("report");
    await expect(reports).toHaveCount(3);
    await expect(reports.first()).toContainText("Spam");
    await expect(reports.first()).toContainText("Reported by");
    await expect(reports.first()).toContainText("Sends this every day.");
    await expect(reports.first().getByTestId("reported-message")).toContainText("Cheap watches, offer 1");
    await fits(page);
    await shot(page, "reports", testInfo);

    await reports.nth(1).getByTestId("report-dismiss").click();
    await expect(reports).toHaveCount(2);
    await expect(page.getByTestId("reports-status")).toHaveText("Sent to the group.");
    const dismissed = await calls(page, "dismissReports");
    expect(dismissed.map((call) => call.slice(2))).toEqual([[["e".repeat(63) + "2"], ""]]);

    await reports.first().getByTestId("report-delete").click();
    const question = page.getByTestId("delete-reported");
    await expect(question).toContainText("Delete message?");
    await expect(question).toContainText("Dismissing a report does not delete the message.");
    await shot(page, "report-delete-question", testInfo);
    await question.getByTestId("confirm").click();
    const reported = await page.evaluate(() => window.reportedMessages[0]);
    await expect.poll(async () => (await calls(page, "deleteMessage")).map((call) => call[2])).toEqual([reported]);
    await expect(reports.first().getByTestId("reported-message")).toContainText("This message was deleted.");
    await expect(reports.first().getByTestId("report-delete")).toBeDisabled();
  });

  test("none, loading, a failure and long texts", async ({ page }, testInfo) => {
    await openReports(page, "reports=0");
    await expect(page.getByTestId("no-reports")).toHaveText("No reports to review.");
    await shot(page, "reports-empty", testInfo);

    await openReports(page, "reports=1&hold=contentReports");
    await expect(page.getByTestId("reports-loading")).toBeVisible();
    await shot(page, "reports-loading", testInfo);

    await openReports(page, "reports=1&refuse=contentReports");
    await expect(page.getByTestId("reports-error")).toBeVisible();
    await fits(page);
    await shot(page, "reports-failed", testInfo);

    await openReports(page, "reports=2&long");
    await expect(page.getByTestId("report")).toHaveCount(2);
    await fits(page);
    await shot(page, "reports-long", testInfo);
  });

  test("in a group's details, for its admins", async ({ page }, testInfo) => {
    const [self, ana, ben] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string, string];
    const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
    const neighbours = groupOf("Neighbours");

    await page.goto("/tests/browser/group-details/index.html");
    await page.getByTestId(`chat-${neighbours}`).click();
    await page.getByTestId("open-group-details").click();
    await expect(page.getByTestId("group-details")).toBeVisible();
    // A report comes in, as from a member.
    await page.evaluate(
      ([group = "", author = "", reporter = ""]) => {
        const messageIdHex = window.fake.receiveMessage(group, "Cheap watches, today only");
        window.fake.receiveReport(group, {
          reportIdHex: "f".repeat(64),
          messageIdHex,
          messageAuthor: author,
          reporter,
          reason: "spam",
          explanation: "",
          reportedAt: 1_772_440_000,
          dismissed: false,
        });
      },
      [neighbours, ana, ben],
    );
    // In the one Group admin section (5.3.19).
    const section = page.getByRole("region", { name: "Group admin" });
    await section.getByTestId("open-reports").scrollIntoViewIfNeeded();
    await fits(page);
    await shot(page, "details-moderation", testInfo);
    await section.getByTestId("open-reports").click();
    await expect(page.getByTestId("report")).toHaveCount(1);
    await expect(page.getByTestId("report")).toContainText("Cheap watches, today only");
    await fits(page);
    await shot(page, "details-reports", testInfo);

    // Who is no admin has no such section.
    await page.goto("/tests/browser/group-details/index.html");
    await page.getByTestId(`chat-${groupOf("Book club")}`).click();
    await page.getByTestId("open-group-details").click();
    await expect(page.getByTestId("group-details")).toBeVisible();
    await expect(page.getByTestId("open-reports")).toHaveCount(0);
  });

  test("only admins review them", async ({ page }) => {
    await goto(page, "reports=1");
    await openChat(page, "Book club");
    await expect(page.getByTestId("open-reports")).toHaveCount(0);
  });
});

test.describe("history notices", () => {
  test("the account's, each dismissed by the user", async ({ page }, testInfo) => {
    await goto(page, "notices");
    const notices = page.getByTestId("history-notice");
    // The group's notice is the group's.
    await expect(notices).toHaveCount(2);
    await expect(notices.first()).toContainText("History may be incomplete");
    await expect(notices.first()).toContainText("Some messages may not have reached this device.");
    await expect(notices.nth(1)).toContainText("Messages from while you were away may be incomplete.");
    await fits(page);
    await shot(page, "history-notices", testInfo);

    await notices.first().getByTestId("history-dismiss").click();
    await expect(notices).toHaveCount(1);
    expect((await calls(page, "dismissHistoryNotice")).map((call) => call[1])).toEqual(["a".repeat(48)]);

    await page.evaluate(() => window.fake.refuse("dismissHistoryNotice"));
    await notices.first().getByTestId("history-dismiss").click();
    await expect(toast(page)).toContainText("Couldn’t dismiss notice");
    await expect(notices).toHaveCount(1);
    await shot(page, "history-dismiss-failed", testInfo);
  });
});
