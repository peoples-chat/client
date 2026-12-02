// SPDX-License-Identifier: AGPL-3.0-only
// #954: Add to group and an admin's decline ask before a change of a group that may be behind, as every change does.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/954/${name}-${project.name}.png`, animations: "disabled" });
const [self] = fakePeople;
const choir = seedChats(self?.accountIdHex ?? "").find(({ row }) => row.title === "Choir")?.row.groupIdHex ?? "";

/** Nothing sticks out of the screen, or of a sheet or dialog. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".ui-modal, .ui-modal-body, .invitation-answer")].some(
      (box) => box.scrollWidth > box.clientWidth,
    ),
  );
  expect(wide).toBe(false);
}

const prompt = (page: Page) => page.getByTestId("advisory-prompt");

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("adding somebody to a group that may be behind asks first, and Wait is a note", async ({ page }, testInfo) => {
  // Somebody who is in no group yet.
  await page.goto("/tests/browser/profile/index.html?person=4&fail=inviteMembers:GroupCatchingUp");
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await page.getByTestId("add-to-group").click();
  const sheet = page.getByTestId("add-to-group-sheet");
  await sheet.getByTestId(/^group-/).first().click();
  await expect(prompt(page)).toContainText("This chat may be out of date");
  await expect(prompt(page)).toContainText("leave the people you invite with an invitation that no longer works");
  await fits(page);
  await shot(page, "add-to-group-advisory", testInfo);
  await prompt(page).getByRole("button", { name: "Wait" }).click();
  await expect(page.getByTestId("add-failed")).toHaveText("Group not changed. Try again once this chat has synced.");
  await expect(page.getByText("Invite failed")).toHaveCount(0);
  await fits(page);
  await shot(page, "add-to-group-waited", testInfo);
});

test("an admin who declines asks before stepping down in a group that may be behind", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/groups/index.html?admin&fail=selfDemoteAdmin:GroupCatchingUp");
  await page.getByTestId(`chat-${choir}`).click();
  await page.getByTestId("decline-invitation").click();
  await page.getByTestId("confirm").click();
  await expect(prompt(page)).toContainText("This chat may be out of date");
  await expect(prompt(page)).toContainText("Changing the group now could split it for everyone");
  await fits(page);
  await shot(page, "decline-advisory", testInfo);
  await prompt(page).getByRole("button", { name: "Wait" }).click();
  await expect(page.getByText("Group not changed. Try again once this chat has synced.")).toBeVisible();
  // Still to be answered.
  await expect(page.getByTestId("invitation")).toBeVisible();
  await expect(page.getByTestId("decline-invitation")).toBeEnabled();
  await fits(page);
  await shot(page, "decline-waited", testInfo);
});
