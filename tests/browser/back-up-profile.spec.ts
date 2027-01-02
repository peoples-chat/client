// SPDX-License-Identifier: AGPL-3.0-only
// "Back up your profile" (#410, UI spec U8; boards 7.9.2 and 7.9.3), in the app as main.tsx starts it: the chat list's card
// after the first real chat, once more a week later; the row in Profile with the backup's state; the page in neutral colours.
import type { Page, TestInfo } from "@playwright/test";
import { expect, onHost, test } from "./either";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/410/${name}-${project.name}.png`, animations: "disabled" });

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

/** The fake core's record of every profile, put back as if the card was first shown `days` ago. */
const firstShownDaysAgo = (page: Page, days: number) =>
  page.evaluate((ago) => {
    const records = JSON.parse(localStorage.getItem("fake.profileBackups") ?? "{}") as Record<string, { offered?: number[] }>;
    for (const record of Object.values(records)) record.offered = [Date.now() - ago * 24 * 60 * 60 * 1000];
    localStorage.setItem("fake.profileBackups", JSON.stringify(records));
  }, days);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the chat list offers the backup after the first real chat, once more a week later, then not", async ({
  page,
}, testInfo) => {
  const errors = watch(page);
  const start = isDesktop(testInfo) ? "/" : "/?phone";
  // The fake's profile has chats with messages in them.
  await page.goto(start);
  const card = page.getByTestId("backup-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Back up your profile");
  await expect(card).toContainText("Save a copy of your profile key, so you can sign in again if you lose this device.");
  await expect(card.getByTestId("backup-card-back-up")).toHaveText("Back up");
  await expect(card.getByTestId("backup-card-dismiss")).toHaveText("Not now");
  await fits(page);
  await shot(page, "chat-list-card", testInfo);
  await card.getByTestId("backup-card-dismiss").click();
  await expect(card).toHaveCount(0);

  // Within the week: not again.
  await page.reload();
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(card).toHaveCount(0);

  // A week on, and after it: the fake's record is moved back. The core's cannot be against the dev host; the core's tests
  // have the week (identity/backup_tests.rs).
  if (onHost) return expect(errors).toEqual([]);
  await firstShownDaysAgo(page, 8);
  await page.reload();
  await expect(card).toBeVisible();

  // Then only in Profile.
  await firstShownDaysAgo(page, 30);
  await page.evaluate(() => {
    const records = JSON.parse(localStorage.getItem("fake.profileBackups") ?? "{}") as Record<string, { offered?: number[] }>;
    for (const record of Object.values(records)) record.offered = [...(record.offered ?? []), Date.now() - 1000];
    localStorage.setItem("fake.profileBackups", JSON.stringify(records));
  });
  await page.reload();
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(card).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Back up opens the page; a saved file is a backup, and the row in Profile says so", async ({ page }, testInfo) => {
  const errors = watch(page);
  await page.goto(isDesktop(testInfo) ? "/" : "/?phone");
  await page.getByTestId("backup-card-back-up").click();
  const keys = page.getByTestId("page-keys");
  await expect(keys).toBeVisible();
  await expect(page.getByRole("heading", { name: "Back up your profile" })).toBeVisible();
  const why = page.getByTestId("backup-why");
  await expect(why).toContainText("Why back up");
  await expect(why).toHaveClass(/ui-card-info/);
  await expect(page.getByTestId("backup-state")).toHaveText("Not backed up yet. Your profile key is only on this device.");
  await fits(page);
  await shot(page, "backup-page", testInfo);

  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("save-key-file").click();
  // A computer's save panel says where; a phone's share sheet took it.
  if (isDesktop(testInfo)) await expect(page.getByText("Saved as “peoples.chat profile key.txt”.")).toBeVisible();
  await expect(page.getByTestId("backup-state")).toHaveText(/^Backed up on .+, saved as a file\.$/);
  await shot(page, "backup-page-backed-up", testInfo);

  // Back leads to Profile, whose row says the same.
  await (isDesktop(testInfo) ? page.getByTestId("page-back") : page.getByTestId("main").getByTestId("back")).click();
  const row = page.getByTestId("profile-key");
  await expect(row).toContainText("Back up your profile");
  await expect(row).toContainText(/Backed up on .+, saved as a file\./);
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "profile-row-backed-up", testInfo);

  // And the chat list no longer offers it.
  await page.reload();
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("backup-card")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the row in Profile says when there is no backup yet", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html");
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-profile").click();
  const row = page.getByTestId("profile-key");
  await expect(row).toHaveText("Back up your profileNot backed up yet. Your profile key is only on this device.");
  await row.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "profile-row", testInfo);
});
