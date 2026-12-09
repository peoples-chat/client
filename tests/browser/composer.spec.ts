// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/224/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

// The fake's chats end in the morning of 2 March 2026. Timers run.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function open(page: Page, search = "", chat = "Weekend trip") {
  await page.goto(`/tests/browser/composer/index.html?chat=${encodeURIComponent(chat)}${search}`);
  await page.getByTestId(`chat-${chat}`).click();
}

const text = (page: Page) => page.getByTestId("composer-text");
const sendButton = (page: Page) => page.getByTestId("composer-send");
const bubbles = (page: Page) => page.getByTestId("bubble");
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

async function ready(page: Page) {
  await expect(bubbles(page).first()).toBeAttached();
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

const sendingFails = (page: Page, code: string, times = 1) =>
  page.evaluate(
    ([name, count]) => window.fake.fail("sendMessageDraftWithClientToken", { code: name } as never, count as number),
    [code, times] as const,
  );

test("an empty composer", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await expect(text(page)).toHaveAttribute("placeholder", "Message");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  // On a computer, at any width, opening a chat puts the cursor in the text (U16, #417); a phone's is in composer-focus.spec.ts.
  await expect(text(page)).toBeFocused();
  if (isDesktop(testInfo)) await expect(sendButton(page)).toBeDisabled();
  else await expect(sendButton(page)).toBeHidden();
  await fits(page);
  await shot(page, "empty", testInfo);
});

test("Return sends, at once and in order, and Shift and Return makes a new line", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await page.evaluate(() => {
    const gate = window.fake.hold("sendMessageDraftWithClientToken");
    window.release = () => gate.release();
  });
  await text(page).fill("First");
  await text(page).press("Shift+Enter");
  await text(page).pressSequentially("with two lines");
  await expect(text(page)).toHaveValue("First\nwith two lines");
  await shot(page, "two-lines", testInfo);
  await text(page).press("Enter");
  await expect(text(page)).toHaveValue("");
  await expect(text(page)).toBeFocused();
  await text(page).fill("Second");
  await sendButton(page).click();
  await expect(bubbles(page).last()).toHaveText(/Second/);
  await expect(bubbles(page).last()).toHaveAttribute("data-status", "sending");
  await expect(bubbles(page).last()).toBeInViewport();
  await expect(bubbles(page).nth(-2)).toHaveText(/First\s+with two lines/);
  await shot(page, "sending", testInfo);
  await page.evaluate(() => window.release());
  await expect(bubbles(page).last()).toHaveAttribute("data-status", "sent");
  await expect(bubbles(page).nth(-2)).toHaveAttribute("data-status", "sent");
  await expect(bubbles(page).filter({ hasText: "Second" })).toHaveCount(1);
  await expect(bubbles(page).last()).toBeInViewport();
  await fits(page);
  await shot(page, "sent", testInfo);
});

test("a Return that ends what an input method composes sends nothing", async ({ page }) => {
  await open(page);
  await ready(page);
  await text(page).fill("にほん");
  await text(page).dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await expect(text(page)).toHaveValue("にほん");
  // Safari's.
  await text(page).dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
  await expect(text(page)).toHaveValue("にほん");
});

test("with a keyboard on the screen, Return makes a new line", async ({ page }) => {
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = (query) => match(query.includes("pointer: coarse") ? "all" : query);
  });
  await open(page);
  await ready(page);
  await text(page).fill("One");
  await text(page).press("Enter");
  await text(page).pressSequentially("two");
  await expect(text(page)).toHaveValue("One\ntwo");
  await sendButton(page).click();
  await expect(text(page)).toHaveValue("");
});

test("grows to four lines and then scrolls, shrinks after sending, and can be made large", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  const height = async () => (await text(page).boundingBox())?.height ?? 0;
  const one = await height();
  await text(page).fill("one\ntwo");
  expect(await height()).toBeGreaterThan(one);
  await text(page).fill(Array.from({ length: 12 }, (_, line) => `line ${line + 1}`).join("\n"));
  expect(await height()).toBe(112);
  await fits(page);
  await shot(page, "long", testInfo);
  await page.getByRole("button", { name: "Expand editor" }).click();
  await expect(text(page)).toBeFocused();
  expect(await height()).toBeGreaterThan(300);
  // The end stays in sight, however large the text is.
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
  await expect(page.getByTestId("scroll-down")).toBeHidden();
  await fits(page);
  await shot(page, "expanded", testInfo);
  await page.getByRole("button", { name: "Collapse editor" }).click();
  expect(await height()).toBe(112);
  await page.getByRole("button", { name: "Expand editor" }).click();
  await sendButton(page).click();
  await expect(text(page)).toHaveValue("");
  expect(await height()).toBe(one);
});

test("a draft is there again, and one that cannot be read says so", async ({ page }, testInfo) => {
  await open(page, "", "Ben");
  await ready(page);
  await expect(text(page)).not.toHaveValue("");
  const draft = await text(page).inputValue();
  await shot(page, "draft", testInfo);
  await text(page).fill(`${draft} and more`);
  // Leaving saves it at once.
  if (isDesktop(testInfo)) await page.getByRole("button", { name: "Settings" }).first().click();
  else await page.getByRole("button", { name: "Back" }).click();
  await expect
    .poll(() => page.evaluate(() => window.fake.calls("saveMessageDraftInputsIfRevision").at(-1)?.[2]))
    .toBe(`${draft} and more`);

  await open(page, "&fail=selectedMessageDraft:AccountWorkerBusy", "Ben");
  await ready(page);
  await expect(page.getByText("Couldn’t load draft")).toBeVisible();
  await shot(page, "draft-failed", testInfo);
});

test("nothing is sent until the draft was read", async ({ page }, testInfo) => {
  await open(page, "&hold=selectedMessageDraft", "Ben");
  await ready(page);
  await text(page).fill("Hello");
  await expect(sendButton(page)).toBeDisabled();
  await text(page).press("Enter");
  await expect(text(page)).toHaveValue("Hello");
  await shot(page, "draft-loading", testInfo);
});

test("a draft that changed elsewhere", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  // Armed before the text changes: the save comes a quarter of a second after it, which is no time on a busy machine.
  await page.evaluate(() => {
    window.fake.fail("saveMessageDraftInputsIfRevision", { code: "MessageDraftRevisionConflict" });
  });
  await text(page).fill("Mine");
  const dialog = page.getByRole("dialog", { name: "Draft changed" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("conflict-keep")).toBeFocused();
  await shot(page, "conflict", testInfo);
  await page.getByTestId("conflict-keep").click();
  await expect(dialog).toBeHidden();
  await expect(text(page)).toHaveValue("Mine");
});

test("a reply", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await page.getByTestId("reply").last().click();
  const banner = page.getByTestId("composer-reply");
  await expect(banner).toContainText("Replying to");
  await expect(text(page)).toBeFocused();
  await shot(page, "reply", testInfo);
  await page.getByRole("button", { name: "Cancel reply" }).click();
  await expect(banner).toBeHidden();
  await page.getByTestId("reply").last().click();
  await text(page).fill("I do");
  await text(page).press("Enter");
  await expect(banner).toBeHidden();
  await expect(bubbles(page).last()).toContainText("I do");
  await expect(bubbles(page).last().locator(".bubble-quote")).toBeVisible();
  await shot(page, "reply-sent", testInfo);
});

test("somebody is mentioned, with keys and with a press", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await text(page).click();
  await text(page).pressSequentially("Hi @");
  const people = page.getByRole("listbox", { name: "People to mention" });
  await expect(people.getByRole("option")).toHaveCount(4);
  await expect(people.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  // By name only: no key beside the names, and no second line while every name is different (5.2.6).
  await expect(people).not.toContainText("npub1");
  await expect(people.getByTestId("person-second-line")).toHaveCount(0);
  await fits(page);
  await shot(page, "mentions", testInfo);
  await text(page).press("ArrowDown");
  await expect(people.getByRole("option", { name: /^Ben/ })).toHaveAttribute("aria-selected", "true");
  await text(page).press("Enter");
  await expect(text(page)).toHaveValue("Hi @Ben ");
  await text(page).pressSequentially("and @car");
  await people.getByRole("option", { name: /^Carla/ }).click();
  await expect(text(page)).toHaveValue("Hi @Ben and @Carla ");
  await expect(text(page)).toBeFocused();
  await text(page).pressSequentially("@");
  await text(page).press("Escape");
  await expect(people).toBeHidden();
  await text(page).press("Backspace");
  await text(page).press("Enter");
  await expect(text(page)).toHaveValue("");
  await expect
    .poll(() => page.evaluate(() => window.fake.calls("saveMessageDraftInputsIfRevision").at(-1)?.[2]))
    .toMatch(/^Hi @npub1\w{58} and @npub1\w{58}$/);
});

test("a text that is too long is not sent", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await text(page).fill("a".repeat(8012));
  await expect(page.getByTestId("composer-overage")).toHaveText("12 characters over");
  await expect(text(page)).toHaveAttribute("aria-invalid", "true");
  await text(page).press("Enter");
  await expect(page.getByText("Shorten your message, then send again.")).toBeVisible();
  await expect(text(page)).toHaveValue("a".repeat(8012));
  await fits(page);
  await shot(page, "too-long", testInfo);
  await text(page).fill("a".repeat(8000));
  await expect(page.getByTestId("composer-overage")).toBeHidden();
});

test("a message that was not sent can be tried again and deleted", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await sendingFails(page, "UserBlocked", 2);
  await text(page).fill("Hello?");
  await text(page).press("Enter");
  await expect(bubbles(page).last()).toHaveAttribute("data-status", "failed");
  await expect(page.getByText("Send failed")).toBeVisible();
  await shot(page, "failed", testInfo);
  await page.getByTestId("failed").click();
  await expect(page.getByRole("dialog", { name: "Message not sent" })).toBeVisible();
  await expect(page.getByTestId("failed-retry")).toBeFocused();
  await shot(page, "failed-actions", testInfo);
  await page.getByTestId("failed-retry").click();
  await expect(bubbles(page).last()).toHaveAttribute("data-status", "sent");

  await text(page).fill("Again?");
  await text(page).press("Enter");
  await page.getByTestId("failed").click();
  await page.getByTestId("failed-discard").click();
  await expect(bubbles(page).filter({ hasText: "Again?" })).toHaveCount(0);

  // One that relays refuse is MDK's.
  await page.evaluate(() => window.fake.failNextSend());
  await text(page).fill("Refused");
  await text(page).press("Enter");
  await expect(bubbles(page).last()).toHaveAttribute("data-status", "failed");
  await page.getByTestId("failed").click();
  await page.getByTestId("failed-discard").click();
  await expect(bubbles(page).filter({ hasText: "Refused" })).toHaveCount(0);
});

test("a message relays refused shows as sending while it is tried again, and as sent when they took it", async ({ page }, testInfo) => {
  await open(page);
  await ready(page);
  await page.evaluate(() => {
    window.fake.failNextSend();
    const { retryGroupConvergence } = window.fake.commands;
    window.fake.commands.retryGroupConvergence = async (...args) => {
      const answer = await retryGroupConvergence(...args);
      return answer.status === "ok" ? { ...answer, data: { ...answer.data, published: 1 } } : answer;
    };
    const gate = window.fake.hold("retryGroupConvergence");
    window.release = () => gate.release();
  });
  await text(page).fill("Refused");
  await text(page).press("Enter");
  const last = bubbles(page).last();
  await expect(last).toHaveAttribute("data-status", "failed");
  await page.getByTestId("failed").click();
  await page.getByTestId("failed-retry").click();
  await expect(last).toHaveAttribute("data-status", "sending");
  await expect(page.getByTestId("failed")).toHaveCount(0);
  await shot(page, "retrying", testInfo);
  await page.evaluate(() => window.release());
  await expect(last).toHaveAttribute("data-status", "sent");
  await expect(last).toContainText("Refused");
});

// whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (discardDurableFailedSend): the Delete stays a delete for
// the user only. That it hides the row is in actions.spec.ts, where the action model is.
test("a message that is no failed one any more is deleted for the user only, without a warning", async ({ page }) => {
  await open(page);
  await ready(page);
  await page.evaluate(() => {
    window.fake.failNextSend();
    window.fake.commands.discardFailedSend = async () => ({
      status: "ok",
      data: { outcome: "notFailedSend", mediaCiphertextSha256: [], erasurePending: false },
    });
  });
  await text(page).fill("Refused");
  await text(page).press("Enter");
  await page.getByTestId("failed").click();
  await page.getByTestId("failed-discard").click();
  await expect.poll(() => page.evaluate(() => window.deletedForMe.length)).toBe(1);
  await expect(page.getByTestId("toast")).toHaveCount(0);
});

test("sending leads back to the end", async ({ page }) => {
  await open(page);
  await ready(page);
  const box = await page.getByTestId("timeline-scroller").boundingBox();
  if (!box) throw new Error("no timeline");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1500);
  await expect(page.getByTestId("scroll-down")).toBeVisible();
  await text(page).fill("From above");
  await text(page).press("Enter");
  await expect(bubbles(page).filter({ hasText: "From above" })).toBeInViewport();
  await expect(page.getByTestId("scroll-down")).toBeHidden();
});

test("a chat that was left, and one that is getting ready", async ({ page }, testInfo) => {
  await open(page, "", "Running group");
  await expect(page.getByTestId("composer-inactive")).toHaveText("You left the group");
  await expect(text(page)).toBeHidden();
  await fits(page);
  await shot(page, "left", testInfo);

  await open(page, "&hold=openConversationWindow");
  await expect(page.getByTestId("composer")).toBeVisible();
  await text(page).fill("Hello");
  await expect(page.getByTestId("composer-blocked")).toHaveText("This chat is still getting ready. Give it a moment.");
  await expect(sendButton(page)).toBeDisabled();
  await fits(page);
  await shot(page, "getting-ready", testInfo);

  await open(page, "", "Choir");
  await expect(page.getByText("No messages yet")).toBeVisible();
  await expect(page.getByTestId("composer")).toBeHidden();
});

test("what is on the screen is read, and what is not seen is not", async ({ page }) => {
  const marks = () => page.evaluate(() => window.fake.calls("markTimelineMessageRead").map((call) => call[2]));
  await open(page, "", "Ana");
  await ready(page);
  await expect.poll(marks).toHaveLength(1);
  const id = await page.evaluate(() => window.fake.receiveMessage(window.group, "One more"));
  await expect.poll(marks).toContain(id);

  await open(page);
  await ready(page);
  await expect.poll(marks).toHaveLength(1);
  const box = await page.getByTestId("timeline-scroller").boundingBox();
  if (!box) throw new Error("no timeline");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1500);
  await expect(page.getByTestId("scroll-down")).toBeVisible();
  const before = await marks();
  const unseen = await page.evaluate(() => window.fake.receiveMessage(window.group, "Not seen"));
  await expect(bubbles(page).filter({ hasText: "Not seen" })).not.toBeInViewport();
  await page.waitForTimeout(500);
  expect(await marks()).toEqual(before);
  await page.getByTestId("scroll-down").click();
  await expect.poll(marks).toContain(unseen);
});
