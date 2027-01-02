// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/240/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2026-03-02T09:30:00Z") });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/polls/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("poll").last()).toBeInViewport();
  // The chat is marked read first (100 ms after it is shown): a change of the window while the votes are shown reads them
  // again.
  await page.clock.runFor(1_000);
}

const closed = (page: Page) => page.getByTestId("poll").filter({ hasText: "Which day" });
const books = (page: Page) => page.getByTestId("poll").filter({ hasText: "Which books" });
const lunch = (page: Page) => page.getByTestId("poll").filter({ hasText: "lunch on Friday" });
const options = (poll: ReturnType<typeof lunch>) => poll.getByTestId("poll-option");
const calls = (page: Page) => page.evaluate(() => window.fake.calls("castPollVote").map((call) => call[3]));

/** Nothing is wider than the screen, and nothing but the timeline scrolls. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function newPoll(page: Page, question = "Tea?", labels = ["Yes", "No"]) {
  await page.getByTestId("new-poll").click();
  await page.getByTestId("poll-question-field").fill(question);
  for (const [index, label] of labels.entries()) {
    if (index > 1) await page.getByTestId("poll-add-option").click();
    await page.getByTestId("poll-option-field").nth(index).fill(label);
  }
}

test("polls in a conversation", async ({ page }, testInfo) => {
  await open(page);
  await expect(lunch(page)).toHaveAccessibleName("Poll: Where should we have lunch on Friday?");
  await expect(lunch(page).getByTestId("poll-footer")).toHaveText("Tap the one you like");
  await expect(lunch(page).getByRole("button", { name: "Tacos, 2 votes" })).toHaveAttribute("aria-pressed", "false");
  await expect(books(page).getByTestId("poll-footer")).toHaveText(/ · Ends Mar 3, 2026, 9:30/);
  await expect(books(page).getByTestId("poll-count")).toHaveText(["1", "3", "0"]);
  await fits(page);
  await shot(page, "polls", testInfo);

  await closed(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
  await expect(closed(page).getByTestId("poll-footer")).toHaveText("4 votes · Final results");
  await expect(closed(page).getByTestId("poll-option").getByRole("button")).toHaveCount(0);
  await expect(options(closed(page)).nth(1)).toContainText("Tuesday, 3 votes, Selected");
  await shot(page, "polls-closed", testInfo);
});

test("a vote is on its way, is counted and can be changed", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => Object.assign(window, { gate: window.fake.hold("castPollVote") }));
  await options(lunch(page)).first().click();
  await expect(lunch(page).getByTestId("poll-sending")).toBeVisible();
  await expect(lunch(page).getByRole("button", { name: "Tacos, 2 votes, Sending…" })).toBeVisible();
  // What is counted is shown until the new vote is.
  await expect(options(lunch(page)).first()).toHaveAttribute("aria-pressed", "false");
  await shot(page, "vote-sending", testInfo);
  await page.evaluate(() => (window as unknown as { gate: { release(): void } }).gate.release());
  await expect(lunch(page).getByRole("button", { name: "Tacos, 3 votes" })).toHaveAttribute("aria-pressed", "true");
  await expect(lunch(page).getByTestId("poll-sending")).toHaveCount(0);
  await shot(page, "voted", testInfo);

  // By the keyboard, another one; the one that is chosen stays.
  await options(lunch(page)).nth(1).focus();
  await page.keyboard.press("Enter");
  await expect(options(lunch(page)).nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(options(lunch(page)).first()).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await options(books(page)).first().click();
  await expect(options(books(page)).first()).toHaveAttribute("aria-pressed", "true");
  expect(await calls(page)).toEqual([["0"], ["1"], ["0", "1"]]);
});

test("a vote that fails is taken back and said", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => window.fake.fail("castPollVote", { code: "AccountWorkerBusy" }));
  await options(lunch(page)).first().click();
  await expect(page.getByText("Vote failed")).toBeVisible();
  await expect(lunch(page).getByTestId("poll-sending")).toHaveCount(0);
  await expect(options(lunch(page)).first()).toHaveAttribute("aria-pressed", "false");
  await shot(page, "vote-failed", testInfo);
});

test("a poll on the screen closes at its deadline", async ({ page }) => {
  await open(page);
  await expect(books(page).getByRole("button", { name: /^Kallocain/ })).toBeVisible();
  await page.clock.runFor(86_402_000);
  await expect(books(page).getByTestId("poll-footer")).toHaveText("3 votes · Final results");
  await expect(books(page).getByRole("button", { name: /^Kallocain/ })).toHaveCount(0);
});

test("without a right to write there is no voting and no new poll, but the votes", async ({ page }, testInfo) => {
  await open(page, "chat=Running%20group");
  await expect(page.getByTestId("new-poll")).toHaveCount(0);
  await expect(lunch(page).getByRole("button", { name: /^Tacos/ })).toHaveCount(0);
  await expect(page.getByTestId("composer-inactive")).toBeVisible();
  await shot(page, "left", testInfo);
  await lunch(page).getByTestId("view-votes").click();
  await expect(page.getByTestId("poll-voter")).toHaveCount(3);
});

test("a poll that cannot be read, and one that was deleted", async ({ page }, testInfo) => {
  await open(page, "blank");
  const unreadable = page.getByText("This poll can’t be displayed.");
  await unreadable.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(unreadable).toBeVisible();
  await expect(page.getByTestId("deleted")).toBeVisible();
  await expect(page.getByTestId("poll")).toHaveCount(3);
  await shot(page, "polls-unreadable", testInfo);
});

test("a new poll is written, sent and closes", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("new-poll").click();
  const sheet = page.getByRole("dialog", { name: "Ask something" });
  await expect(sheet.getByLabel("Question")).toBeFocused();
  // Two answers are the least: there is nothing to take away.
  await expect(page.getByTestId("poll-remove-option")).toHaveCount(0);
  await fits(page);
  await shot(page, "composer", testInfo);

  await sheet.getByLabel("Question").fill("Who brings the cake?");
  // Tab goes on, Return sends what there is.
  await page.keyboard.press("Tab");
  await expect(sheet.getByLabel("Option 1", { exact: true })).toBeFocused();
  await page.keyboard.type("Ana");
  await sheet.getByLabel("Option 2", { exact: true }).fill("Ben");
  await page.getByTestId("poll-add-option").click();
  await expect(sheet.getByLabel("Option 3", { exact: true })).toBeFocused();
  await page.getByTestId("poll-add-option").click();
  await sheet.getByLabel("Option 4", { exact: true }).fill("Carla");
  await sheet.getByRole("button", { name: "Remove option 3" }).click();
  await expect(sheet.getByLabel("Option 3", { exact: true })).toBeFocused();
  await expect(sheet.getByLabel("Option 3", { exact: true })).toHaveValue("Carla");
  await sheet.getByRole("switch", { name: "Allow multiple answers" }).click();
  await sheet.getByRole("button", { name: "1 week" }).click();
  await shot(page, "composer-filled", testInfo);

  await page.evaluate(() => Object.assign(window, { gate: window.fake.hold("createPoll") }));
  await sheet.getByLabel("Option 1", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("poll-send")).toHaveAttribute("aria-busy", "true");
  await expect(sheet.getByLabel("Question")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeVisible();
  await shot(page, "composer-sending", testInfo);
  await page.evaluate(() => (window as unknown as { gate: { release(): void } }).gate.release());
  await expect(sheet).toHaveCount(0);
  const sent = page.getByTestId("poll").last();
  await expect(sent).toBeInViewport();
  await expect(sent.getByTestId("poll-question")).toHaveText("Who brings the cake?");
  await expect(sent.getByTestId("poll-footer")).toHaveText(/ · Ends Mar 9, 2026/);
  await expect(sent.getByTestId("view-votes")).toHaveCount(0);
  const asked = await page.evaluate(() => window.fake.calls("createPoll"));
  expect(asked).toHaveLength(1);
  expect(asked[0]?.slice(2, 5)).toEqual(["Who brings the cake?", ["Ana", "Ben", "Carla"], "multipleChoice"]);
});

test("ten options and a long question fit", async ({ page }, testInfo) => {
  await open(page);
  await newPoll(
    page,
    "Which of these should we do on the first weekend of April, if the weather is fine and everybody has time?",
    Array.from({ length: 10 }, (_, index) => `Choice ${index + 1}`),
  );
  await expect(page.getByTestId("poll-add-option")).toHaveCount(0);
  await expect(page.getByTestId("poll-send")).toBeAttached();
  await fits(page);
  await shot(page, "composer-full", testInfo);
  await page.getByTestId("poll-send").click();
  await expect(page.getByTestId("poll").last().getByTestId("poll-option")).toHaveCount(10);
});

test("what is wrong with a new poll is said until it is changed", async ({ page }, testInfo) => {
  await open(page);
  const polls = await page.getByTestId("poll").count();
  await newPoll(page, " ", ["Yes", "yes"]);
  const question = page.getByTestId("poll-question-field");
  await page.getByTestId("poll-send").click();
  await expect(question).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Enter a question.");
  await expect(question).toBeFocused();
  await shot(page, "composer-no-question", testInfo);
  await question.fill("q".repeat(1025));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByTestId("poll-send").click();
  await expect(page.getByRole("alert")).toHaveText("This question is too long.");
  await question.fill("Tea?");
  const error = page.getByTestId("poll-options-error");
  const second = page.getByTestId("poll-option-field").nth(1);
  await page.getByTestId("poll-send").click();
  await expect(error).toHaveText("Each option must be different.");
  await shot(page, "composer-duplicate", testInfo);
  await second.fill("");
  await expect(error).toHaveCount(0);
  await page.getByTestId("poll-send").click();
  await expect(error).toHaveText("Add at least two options.");
  await second.fill("x".repeat(257));
  await page.getByTestId("poll-send").click();
  await expect(error).toHaveText("One of the options is too long.");
  // The back end refused each one, and none was sent.
  expect(await page.evaluate(() => window.fake.calls("createPoll").length)).toBe(5);
  await expect(page.getByTestId("poll")).toHaveCount(polls);
});

test("a poll that was not sent stays to be sent again", async ({ page }, testInfo) => {
  await open(page);
  await newPoll(page);
  await page.evaluate(() => {
    window.fake.fail("createPoll", { code: "AccountWorkerBusy" });
    window.fake.fail("createPoll", { code: "NoUsableRelay" });
  });
  await page.getByTestId("poll-send").click();
  await expect(page.getByTestId("poll-send-error")).toHaveText("Couldn’t send the poll. Try again.");
  await shot(page, "composer-failed", testInfo);
  await page.getByTestId("poll-send").click();
  await expect(page.getByTestId("poll-send-error")).toContainText("server");
  await expect(page.getByTestId("poll-question-field")).toHaveValue("Tea?");
  await page.getByTestId("poll-send").click();
  await expect(page.getByTestId("poll-composer")).toHaveCount(0);
  await expect(page.getByTestId("poll").last()).toContainText("Tea?");
});

test("a poll answers the message that was chosen, and the reply is over then", async ({ page }) => {
  await open(page);
  await lunch(page).click({ button: "right", position: { x: 20, y: 5 } });
  await page.getByTestId("action-reply").click();
  await expect(page.getByTestId("composer-reply")).toBeVisible();
  await newPoll(page);
  await page.getByTestId("poll-send").click();
  await expect(page.getByTestId("composer-reply")).toHaveCount(0);
  await expect(page.getByTestId("quote").last()).toContainText("Poll: Where should we have lunch on Friday?");
  const target = await page.evaluate(() => window.polls.at(-1));
  expect(await page.evaluate(() => window.fake.calls("createPoll")[0]?.[6])).toBe(target);
});

test("with the keyboard on the screen, Return goes on and sends nothing", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => (query.includes("pointer: coarse") ? { ...real(query), matches: true } : real(query));
  });
  await open(page);
  await newPoll(page);
  const entry = page.getByTestId("poll-option-field");
  await page.getByTestId("poll-question-field").press("Enter");
  await expect(entry.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entry.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entry.nth(1)).not.toBeFocused();
  expect(await page.evaluate(() => window.fake.calls("createPoll"))).toEqual([]);
});

test("a message that is being edited leaves no new poll", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const [self] = window.people;
    window.fake.receiveEvent(window.group, { timeline: { sender: self, direction: "sent", plaintext: "Mine" } });
  });
  await expect(page.getByText("Mine", { exact: true })).toBeVisible();
  await page.getByTestId("composer-text").press("ArrowUp");
  await expect(page.getByTestId("composer-edit")).toBeVisible();
  await expect(page.getByTestId("new-poll")).toHaveCount(0);
});

test("who voted for what", async ({ page }, testInfo) => {
  await open(page, "blocked");
  await books(page).getByTestId("view-votes").click();
  const sheet = page.getByRole("dialog", { name: "Votes" });
  await expect(sheet).toContainText("Votes in this poll are visible to everyone in the chat.");
  await expect(page.getByTestId("poll-votes-count")).toHaveText("3 votes");
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText([/^The Left Hand.*1 vote$/, /^A book.*3 votes$/, /^Kallocain0 votes$/]);
  const groups = page.getByTestId("poll-group");
  await expect(groups.nth(0).getByTestId("poll-voter")).toHaveCount(1);
  await expect(groups.nth(1).getByTestId("poll-voter")).toHaveCount(3);
  await expect(groups.nth(2).getByTestId("poll-voter")).toHaveCount(0);
  await expect(groups.nth(1).getByText("You")).toBeVisible();
  await expect(groups.nth(1).getByText("Blocked")).toHaveCount(1);
  await expect(groups.nth(1).getByTestId("poll-voter").first()).toContainText("Mar 2, 2026, 9:30");
  await fits(page);
  await shot(page, "votes", testInfo);

  // Follows what comes in.
  await page.evaluate(() => window.fake.receivePollVote(window.group, window.polls.at(-2) ?? "", window.people[2] ?? "", ["2"]));
  await expect(groups.nth(2).getByTestId("poll-voter")).toHaveCount(1);
  await expect(groups.nth(1).getByTestId("poll-voter")).toHaveCount(2);
  await page.getByTestId("poll-votes-done").click();
  await expect(sheet).toHaveCount(0);
  await expect(books(page).getByTestId("view-votes")).toBeFocused();

  // From the message's menu, too.
  await lunch(page).click({ button: "right", position: { x: 20, y: 5 } });
  await page.getByTestId("action-votes").click();
  await expect(page.getByTestId("poll-votes")).toContainText("Where should we have lunch on Friday?");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("votes come in pages, and a page that fails is tried again", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => {
    const { pollVotes } = window.fake.commands;
    window.fake.commands.pollVotes = (scope, group, id, at, voter) => pollVotes(scope, group, id, at, voter, 2);
  });
  await lunch(page).getByTestId("view-votes").click();
  await expect(page.getByTestId("poll-voter")).toHaveCount(2);
  await expect(page.getByTestId("poll-votes-more")).toBeVisible();
  await shot(page, "votes-more", testInfo);
  await page.evaluate(() => window.fake.fail("pollVotes", { code: "AccountWorkerBusy" }));
  await page.getByTestId("poll-votes-more").click();
  await expect(page.getByTestId("poll-votes-failed")).toHaveText("Couldn’t load votes.");
  await expect(page.getByTestId("poll-voter")).toHaveCount(2);
  await shot(page, "votes-page-failed", testInfo);
  await page.getByTestId("poll-votes-retry").click();
  await expect(page.getByTestId("poll-voter")).toHaveCount(3);
  await expect(page.getByTestId("poll-votes-more")).toHaveCount(0);
});

test("votes that load, that cannot be loaded, that are none, and of a poll that is gone", async ({ page }, testInfo) => {
  await open(page);
  await page.evaluate(() => Object.assign(window, { gate: window.fake.hold("pollVotes") }));
  await lunch(page).getByTestId("view-votes").click();
  await page.clock.runFor(500);
  await expect(page.getByTestId("loading-state")).toBeVisible();
  await shot(page, "votes-loading", testInfo);
  await page.evaluate(() => {
    window.fake.fail("pollVotes", { code: "AccountWorkerBusy" });
    (window as unknown as { gate: { release(): void } }).gate.release();
  });
  await expect(page.getByTestId("poll-votes-failed")).toBeVisible();
  await shot(page, "votes-failed", testInfo);
  await page.evaluate(() => {
    const { pollVotes } = window.fake.commands;
    window.fake.commands.pollVotes = async () => {
      window.fake.commands.pollVotes = pollVotes;
      return { status: "ok", data: { votes: [], hasMoreAfter: false } };
    };
  });
  await page.getByTestId("poll-votes-retry").click();
  await expect(page.getByTestId("poll-no-votes")).toHaveText("No votes yet.");
  await shot(page, "votes-none", testInfo);
  await page.getByTestId("poll-votes-done").click();

  // Their own poll, deleted on another device.
  await books(page).getByTestId("view-votes").click();
  await expect(page.getByTestId("poll-voter")).toHaveCount(4);
  await page.evaluate(() => {
    const [scope, group, id] = window.fake.calls("pollVotes").at(-1) ?? [];
    return window.fake.commands.deleteMessage(scope ?? "", group ?? "", id ?? "");
  });
  const sheet = page.getByTestId("poll-votes");
  await expect(sheet).toContainText("This poll was deleted or is no longer available.");
  await expect(page.getByTestId("poll-voter")).toHaveCount(0);
  await shot(page, "votes-gone", testInfo);
});
