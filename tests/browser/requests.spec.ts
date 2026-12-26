// SPDX-License-Identifier: AGPL-3.0-only
// Message requests as drawn (#980): the request row, a request from a person (m-request, 5.2.10) and one to a group
// (5.3.17), with the questions behind Block and Delete and the only admin's case (5.2.12, 5.2.13).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/980/${name}-${project.name}.png`, animations: "disabled" });
const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const ana = groupOf("Ana");
const choir = groupOf("Choir");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".conversation, .invitation-answer, .ui-modal, .chat-row-text")].some(
      (box) => box.scrollWidth > box.clientWidth,
    ),
  );
  expect(wide).toBe(false);
}

async function open(page: Page, chat: string, query = "") {
  await page.goto(`/tests/browser/groups/index.html?request&${query}`);
  await page.getByTestId(`chat-${chat}`).click();
  await expect(page.getByTestId("invitation")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("the list: a request says so, with a Request label", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/groups/index.html?request");
  for (const chat of [ana, choir]) {
    const row = page.getByTestId(`chat-${chat}`);
    await expect(row).toContainText("Wants to chat with you");
    await expect(row.getByText("Request", { exact: true })).toBeVisible();
  }
  await fits(page);
  await shot(page, "list", testInfo);
});

test("a request from a person", async ({ page }, testInfo) => {
  await open(page, ana);
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");
  await expect(page.getByTestId("chat-secondary")).toHaveText("Not in your contacts");
  await expect(page.getByTestId("invitation-text")).toHaveText("Accept to reply. Ana won't know you've seen this.");
  const footer = page.getByTestId("invitation");
  await expect(footer.getByRole("button")).toHaveText(["Block", "Delete", "Accept"]);
  await expect(page.getByTestId("composer-text")).toHaveCount(0);
  // The three buttons share one row.
  const tops = await footer.getByRole("button").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  await fits(page);
  await shot(page, "person", testInfo);

  await page.getByTestId("decline-invitation").click();
  await expect(page.getByRole("alertdialog", { name: "Delete this request?" })).toContainText("Ana will see that you left.");
  await fits(page);
  await shot(page, "person-delete", testInfo);
  await page.getByTestId("cancel").click();

  await page.getByTestId("block-request").click();
  await expect(page.getByTestId("block-dialog")).toBeVisible();
  await fits(page);
  await shot(page, "person-block", testInfo);
  await page.getByTestId("block-confirm").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0);
  // MDK hides a request from somebody blocked.
  await expect(page.getByTestId(`chat-${ana}`)).toHaveCount(0);
  await shot(page, "person-blocked", testInfo);
});

test("a request from a person, accepted", async ({ page }, testInfo) => {
  await open(page, ana);
  await page.getByTestId("accept-invitation").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0);
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await expect(page.getByTestId("chat-secondary")).toHaveText("End-to-end encrypted");
  await expect(page.getByTestId(`chat-${ana}`)).not.toContainText("Request");
  await shot(page, "person-accepted", testInfo);
});

test("a request to a group", async ({ page }, testInfo) => {
  await open(page, choir);
  await expect(page.getByTestId("invitation-text")).toHaveText("Bo Marsh invited you to Choir · 4 people");
  await expect(page.getByTestId("invitation-prompt")).toHaveText("Bo Marsh invited you to Choir");
  // Its picture and name, large, over who asks.
  await expect(page.getByTestId("invitation-intro").getByRole("heading")).toHaveText("Choir");
  await expect(page.getByTestId("invitation").getByRole("button")).toHaveText(["Block", "Decline", "Accept"]);
  await fits(page);
  await shot(page, "group", testInfo);
});

test("a request to a group as an admin, and as the only one", async ({ page }, testInfo) => {
  await open(page, choir, "admin");
  await page.getByTestId("decline-invitation").click();
  await expect(page.getByRole("alertdialog", { name: "Decline this request?" })).toContainText("The group will see that you left.");
  await fits(page);
  await shot(page, "group-admin-decline", testInfo);

  await open(page, choir, "admin=only");
  await expect(page.getByTestId("invitation-text")).toHaveText(
    "You're the only admin of this group, so it needs you first. Accept, then pick another admin before you leave.",
  );
  await expect(page.getByTestId("invitation").getByRole("button")).toHaveText(["Accept"]);
  await fits(page);
  await shot(page, "group-only-admin", testInfo);
  if (isDesktop(testInfo)) await expect(page.getByTestId("accept-invitation")).toBeVisible();
});
