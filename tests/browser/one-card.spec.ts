// SPDX-License-Identifier: AGPL-3.0-only
// One band and one card on the chat list, and "Invite sent" after a new profile's first invite (#409, UI spec U7; boards
// 7.1.6 and 7.11.3), in the app as main.tsx starts it.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/409/${name}-${project.name}.png`, animations: "disabled" });

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
});

const bands = ["radio-banner", "offline-band", "connecting-band"];
const cards = ["device-banner", "history-notice", "first-invite", "notifications-off-card"];
async function shown(page: Page, ids: string[]) {
  const found: string[] = [];
  for (const id of ids) if ((await page.getByTestId(id).count()) > 0) found.push(id);
  return found;
}

test("a new profile's first invite ends on Invite sent, whose Go to my chats asks to notify", async ({ page }, testInfo) => {
  const errors = watch(page);
  const { width, height } = page.viewportSize() ?? { width: 390, height: 844 };
  // The step and the share sheet are a phone's; a computer's width shows the same screen once it is there.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?new&phone");
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Nora Vind");
  await page.getByTestId("continue").click();
  await page.getByTestId("bring-people-share").click();
  const sent = page.getByTestId("invite-sent");
  await expect(sent).toBeVisible();
  await page.setViewportSize({ width, height });
  await expect(sent.getByRole("heading", { level: 1 })).toHaveText("Invite sent");
  await expect(sent.getByTestId("invite-sent-text")).toHaveText("Whoever opens your link lands in a chat with you.");
  await expect(sent.getByTestId("invite-sent-reason")).toHaveText(
    "To hear when they join, allow notifications. Your phone asks you next.",
  );
  await expect(sent.getByTestId("invite-sent-done")).toHaveText("Go to my chats");
  await expect(sent.getByTestId("invite-sent-done")).toBeFocused();
  expect(await calls(page, "askToNotify")).toEqual([]);
  await fits(page);
  await shot(page, "invite-sent", testInfo);

  await sent.getByTestId("invite-sent-done").click();
  await expect(sent).toHaveCount(0);
  await expect(page.getByTestId("chats")).toBeVisible();
  await expect.poll(() => calls(page, "askToNotify")).toHaveLength(1);
  await expect(page.getByTestId("first-invite")).toHaveAttribute("data-card", "out");
  expect(errors).toEqual([]);
});

test("one band and one card: the first of each that is due", async ({ page }, testInfo) => {
  const errors = watch(page);
  await page.goto(isDesktop(testInfo) ? "/" : "/?phone");
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.evaluate(() => {
    const id = (char: string) => char.repeat(48);
    window.fake.setRecoveryStatus({
      notices: [
        { noticeId: id("a"), cause: "deliveryLoss", groupIdHex: null, parkedAtMs: null },
        { noticeId: id("b"), cause: "incrementalHistory", groupIdHex: null, parkedAtMs: null },
        { noticeId: id("c"), cause: "epochGap", groupIdHex: null, parkedAtMs: null },
      ],
    });
    window.fake.setRuntimePhase("starting");
  });
  await expect(page.getByTestId("connecting-band")).toHaveText("Connecting…");
  await expect(page.getByTestId("history-count")).toHaveText("3 notices");
  expect(await shown(page, bands)).toEqual(["connecting-band"]);
  expect(await shown(page, cards)).toEqual(["history-notice"]);
  await expect(page.getByTestId("history-notice")).toHaveCount(1);
  await fits(page);
  await shot(page, "connecting-and-history", testInfo);

  // No internet comes before Connecting…: still one band.
  await page.context().setOffline(true);
  await expect(page.getByTestId("offline-band")).toBeVisible({ timeout: 10_000 });
  expect(await shown(page, bands)).toEqual(["offline-band"]);
  await shot(page, "offline-and-history", testInfo);
  await page.context().setOffline(false);
  await expect(page.getByTestId("connecting-band")).toBeVisible();
  await page.evaluate(() => window.fake.setRuntimePhase("running"));
  await expect(page.getByTestId("connecting-band")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("notifications that are off are one card, shown once", async ({ page }, testInfo) => {
  await page.goto("/?phone&notifications=denied");
  const card = page.getByTestId("notifications-off-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Notifications are off");
  expect(await shown(page, cards)).toEqual(["notifications-off-card"]);
  await fits(page);
  await shot(page, "notifications-off", testInfo);
  // A later start does not show it again.
  await page.reload();
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(card).toHaveCount(0);
});
