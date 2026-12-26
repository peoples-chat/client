// SPDX-License-Identifier: AGPL-3.0-only
// The conversation's header, composer buttons and timer line as the boards draw them (#990): m-chat (1.5.1), m-group-chat
// (1.5.7) and d-chats (2.1.1), on the fake.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/990/${name}-${project.name}.png`, animations: "disabled" });
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
type WithFake = { fake: FakeBackend };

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
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function openChat(page: Page, title: string) {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
  await expect(page.getByTestId("timeline-row").last()).toBeInViewport();
}

/** Sets the chat's timer as an admin would, and says so as MDK does after the commit. */
async function setTimer(page: Page, title: string, seconds: number) {
  await page.evaluate(
    async ([account, group, secs]) => {
      const { fake } = window as unknown as WithFake;
      const scope = await fake.commands.activateAccountScope(account as string);
      if (scope.status === "error") throw new Error("no scope");
      fake.setGroupAdmins(account as string, group as string, [account as string]);
      await fake.commands.updateMessageRetention(scope.data.scopeId, group as string, secs as number);
      fake.emit("groupStateUpdated", { accountIdHex: account as string, groupIdHex: group as string });
    },
    [self, groupOf(title), seconds] as const,
  );
}

const composerIds = (page: Page) =>
  page.locator(".composer-row [data-testid]").evaluateAll((elements) =>
    elements
      .map((element) => element.getAttribute("data-testid"))
      .filter((id) => ["attach-button", "composer-text", "emoji-button", "composer-camera", "voice-mic", "composer-send"].includes(id ?? "")),
  );

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });
  test.beforeEach(({}, testInfo) => test.skip(isDesktop(testInfo), "a phone's composer"));

  test("a chat of two with a timer: the timer in the header, the line at the top, attach, field, camera and mic", async ({
    page,
  }, testInfo) => {
    const errors = watch(page);
    await openChat(page, "Ana");
    await setTimer(page, "Ana", 7 * 86_400);
    await expect(page.getByTestId("chat-timer")).toHaveText("1w");
    await expect(page.getByTestId("timer-line")).toHaveText("Messages disappear after 7 days");
    await expect(page.getByTestId("composer-camera")).toBeVisible();
    expect(await composerIds(page)).toEqual(["attach-button", "composer-text", "emoji-button", "composer-camera", "voice-mic", "composer-send"]);
    // The smiley inside the field, at its end.
    const field = await page.locator(".composer-field").boundingBox();
    const smiley = await page.getByTestId("emoji-button").boundingBox();
    expect(field && smiley && smiley.x + smiley.width <= field.x + field.width && smiley.x > field.x).toBe(true);
    await page.getByTestId("timeline-scroller").evaluate((element) => element.scrollTo(0, 0));
    await expect(page.getByTestId("timer-line")).toBeInViewport();
    await fits(page);
    await shot(page, "chat-of-two-timer", testInfo);

    // Something written: Send alone, without the camera and the mic.
    await page.getByTestId("composer-text").fill("On my way");
    expect(await composerIds(page)).toEqual(["attach-button", "composer-text", "emoji-button", "composer-send"]);
    await shot(page, "composer-written", testInfo);

    // The smiley opens the tray, as before.
    await page.getByTestId("composer-text").fill("");
    await page.getByTestId("emoji-button").click();
    await expect(page.getByTestId("emoji-cell").first()).toBeVisible();
    await shot(page, "composer-tray", testInfo);
    expect(errors).toEqual([]);
  });

  test("the camera button opens the system camera's file field", async ({ page }) => {
    await openChat(page, "Weekend trip");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("composer-camera").click();
    const opened = await chooser;
    expect(opened.isMultiple()).toBe(false);
    await expect(page.getByTestId("composer-camera-input")).toHaveAttribute("capture", "environment");
  });

  test("a group with a timer: members and timer in the header, the line at the top", async ({ page }, testInfo) => {
    await openChat(page, "Book club");
    await setTimer(page, "Book club", 86_400);
    await expect(page.getByTestId("chat-secondary")).toContainText("4 people");
    await expect(page.getByTestId("chat-timer")).toHaveText("1d");
    await expect(page.getByTestId("timer-line")).toHaveText("Messages disappear after 1 day");
    await page.getByTestId("timeline-scroller").evaluate((element) => element.scrollTo(0, 0));
    await fits(page);
    await shot(page, "group-timer", testInfo);
  });
});

test.describe("on a computer", () => {
  test.beforeEach(({}, testInfo) => test.skip(!isDesktop(testInfo), "a computer's composer"));

  test("attach, field, smiley, mic and Send; the timer in the header and the line at the top", async ({ page }, testInfo) => {
    const errors = watch(page);
    await openChat(page, "Ana");
    await setTimer(page, "Ana", 7 * 86_400);
    await expect(page.getByTestId("chat-timer")).toHaveText("1w");
    await expect(page.getByTestId("timer-line")).toBeVisible();
    expect(await composerIds(page)).toEqual(["attach-button", "composer-text", "emoji-button", "voice-mic", "composer-send"]);
    await expect(page.getByTestId("composer-camera")).toHaveCount(0);
    await page.getByTestId("timeline-scroller").evaluate((element) => element.scrollTo(0, 0));
    await fits(page);
    await shot(page, "chat-of-two-timer", testInfo);

    await openChat(page, "Book club");
    await setTimer(page, "Book club", 86_400);
    await expect(page.getByTestId("timer-line")).toHaveText("Messages disappear after 1 day");
    await page.getByTestId("timeline-scroller").evaluate((element) => element.scrollTo(0, 0));
    await shot(page, "group-timer", testInfo);
    expect(errors).toEqual([]);
  });
});
