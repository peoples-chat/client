// SPDX-License-Identifier: AGPL-3.0-only
// Threads (#917), as whitenoise-linux/app/threads.odin has them, in the app as main.tsx starts it on the fake: at both widths, in
// light and dark, with the keyboard, and the screenshots of each state.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

type WithFake = { fake: FakeBackend };

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const club = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/917/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function start(page: Page) {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
}

/** Somebody writes to the club, in a thread or not. Answers the message's id. */
function receive(page: Page, text: string, thread: { root: string; parent: string } | null = null, sender = ana) {
  return page.evaluate(
    ({ group, text, thread, sender, own }) => {
      const tokens = { blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content: text }] }], truncated: false, blankLinesBefore: [0] };
      return (window as unknown as WithFake).fake.receiveEvent(group, {
        timeline: {
          sender,
          ...(own && { direction: "sent" }),
          plaintext: text,
          contentTokens: tokens,
          ...(thread && {
            kind: 1111,
            thread: { rootMessageIdHex: thread.root, parentMessageIdHex: thread.parent },
            replyToMessageIdHex: thread.parent,
          }),
        },
      });
    },
    { group: club, text, thread, sender, own: sender === self },
  );
}

const timelineRow = (page: Page, text: string) => page.getByTestId("timeline-row").filter({ hasText: text });

test("a thread is opened, read, answered, nested and left, with the pointer and the keyboard", async ({ page }, testInfo) => {
  const errors = watch(page);
  await start(page);
  const root = await receive(page, "Who reads chapter 4 aloud on Friday?");
  const first = await receive(page, "I can, if someone brings tea.", { root, parent: root }, fakePeople[2]?.accountIdHex);
  await receive(page, "I'll bring the tea.", { root, parent: first }, fakePeople[3]?.accountIdHex);

  // The conversation: the answers are in the thread, and the root counts them.
  const chip = page.getByTestId("thread-replies");
  await expect(chip).toHaveText("1 reply");
  await expect(timelineRow(page, "I can, if someone brings tea.")).toHaveCount(0);
  await chip.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "conversation-with-replies", testInfo);

  // Opened with the keyboard: the count is a button, named for a screen reader.
  await expect(page.getByRole("button", { name: "1 reply, Thread" })).toBeVisible();
  await chip.focus();
  await page.keyboard.press("Enter");
  const view = page.getByTestId("thread-view");
  await expect(view).toBeVisible();
  await expect(page.getByTestId("thread-title")).toHaveText("Thread");
  await expect(page.getByTestId("thread-title")).toBeFocused();
  await expect(page.getByRole("heading", { name: "Thread" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Thread" })).toBeVisible();
  await expect(page.getByRole("separator", { name: "Thread" })).toBeAttached();
  await expect(page.getByRole("button", { name: "Back" }).last()).toBeVisible();
  await expect(view.getByTestId("thread-root")).toContainText("Who reads chapter 4 aloud on Friday?");
  await expect(view.getByText("• THREAD •")).toBeVisible();
  await expect(view.getByTestId("thread-row")).toHaveCount(1);
  await fits(page);
  await shot(page, "thread", testInfo);

  // Answered: it is there at once, under the others.
  await page.getByTestId("composer-text").fill("Count me in.");
  await page.getByTestId("composer-send").click();
  await expect(view.getByTestId("thread-row")).toHaveCount(2);
  await expect(view.getByTestId("thread-row").last()).toContainText("Count me in.");

  // Nested: the first answer's thread, one level deeper.
  await view.getByTestId("thread-replies").click();
  await expect(page.getByTestId("thread-title")).toHaveText("Thread · 2");
  await expect(view.getByTestId("thread-root")).toContainText("I can, if someone brings tea.");
  // A thread message quotes nothing, also as the root of its own thread.
  await expect(view.getByTestId("thread-root").getByTestId("quote")).toHaveCount(0);
  await expect(view.getByTestId("thread-row")).toHaveCount(1);
  await shot(page, "thread-nested", testInfo);

  // Escape with an empty composer leads out, one level at a time.
  await page.getByTestId("composer-text").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-title")).toHaveText("Thread");
  await page.getByTestId("thread-back").click();
  await expect(page.getByTestId("timeline")).toBeVisible();
  await expect(chip).toHaveText("2 replies");
  await expect(chip).toBeFocused();
  expect(errors).toEqual([]);
});

test("a thread that has no answers yet, and Reply in thread from the menu", async ({ page }, testInfo) => {
  const errors = watch(page);
  await start(page);
  await receive(page, "Shall we read the next book in English?");
  const message = timelineRow(page, "Shall we read the next book in English?");
  await message.getByTestId("bubble").click({ button: "right" });
  const menu = page.getByTestId("action-menu");
  await expect(menu.getByTestId("action-thread")).toHaveText(/Reply in thread/);
  await shot(page, "menu-reply-in-thread", testInfo);
  await menu.getByTestId("action-thread").click();
  await expect(page.getByTestId("thread-empty")).toHaveText("No replies yet");
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await fits(page);
  await shot(page, "thread-empty", testInfo);
  expect(errors).toEqual([]);
});

test("a thread whose root is gone waits, and a failed answer is given back", async ({ page }, testInfo) => {
  const errors = watch(page);
  await start(page);
  const root = await receive(page, "Can someone take the key on Sunday?", null, self);
  await timelineRow(page, "Can someone take the key on Sunday?").getByTestId("bubble").click({ button: "right" });
  await page.getByTestId("action-menu").getByTestId("action-thread").click();
  await expect(page.getByTestId("thread-view")).toBeVisible();

  // The send fails: the text comes back, and the toast says so.
  await page.evaluate(() => (window as unknown as WithFake).fake.fail("sendThreadMessage", { code: "Runtime", details: "relay refused" }));
  await page.getByTestId("composer-text").fill("I will.");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-text")).toHaveValue("I will.");
  await expect(page.getByText("Couldn't send to the thread")).toBeVisible();
  await shot(page, "thread-send-failed", testInfo);
  // Its toast goes before the next state, so that its picture shows only what the deleted root says.
  await expect(page.getByText("Couldn't send to the thread")).toBeHidden({ timeout: 10_000 });

  // The root is deleted: nothing can be sent, and that is said above the composer.
  await page.evaluate(
    async ({ group, id }) => {
      const { fake } = window as unknown as WithFake;
      const scopeId = fake.calls("openConversationWindow").at(-1)?.[0] ?? "";
      await fake.commands.deleteMessage(scopeId, group, id);
    },
    { group: club, id: root },
  );
  await expect(page.getByTestId("thread-placement")).toHaveText("Original message unavailable");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await fits(page);
  await shot(page, "thread-root-unavailable", testInfo);
  expect(errors.filter((error) => !error.includes("relay refused"))).toEqual([]);
});

test("a thread waits for its conversation, and says when it could not be read", async ({ page }, testInfo) => {
  const errors = watch(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [state, text] of [
    ["checking", "Checking the original message…"],
    ["error", "Couldn't check the original message. Please try again."],
  ] as const) {
    await page.goto(`/tests/browser/threads/index.html?state=${state}`);
    await page.getByTestId("open-chat").click();
    await expect(page.getByTestId("thread-view")).toBeVisible();
    await expect(page.getByTestId("thread-placement")).toHaveText(text);
    await expect(page.getByTestId(state === "error" ? "thread-failed" : "loading-state")).toBeVisible();
    // What is written waits: nothing can be sent.
    await page.getByTestId("composer-text").fill("Count me in.");
    await expect(page.getByTestId("composer-send")).toBeDisabled();
    await fits(page);
    await shot(page, `thread-${state}`, testInfo);
  }
  expect(errors).toEqual([]);
});
