// SPDX-License-Identifier: AGPL-3.0-only
// New chat and new group in the design's details (#991): boards 1.4.3, 1.6.5, 1.6.6, 2.1.4 and 5.2.5.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/991/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [, bo, cleo, dani] = fakePeople as [Person, Person, Person, Person];

const chatSheet = (page: Page) => page.getByTestId("new-chat-sheet");
const groupSheet = (page: Page) => page.getByTestId("new-group-sheet");
const header = (sheet: ReturnType<typeof chatSheet>) => sheet.locator(".ui-modal-header");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".new-chat-list, .ui-modal")].some((box) => box.scrollWidth > box.clientWidth),
  );
  expect(wide).toBe(false);
}

async function openNewChat(page: Page, query = "") {
  await page.goto(`/tests/browser/groups/index.html?${query}`);
  await page.getByTestId("new-chat").click();
  await expect(chatSheet(page)).toBeVisible();
}

/** Whether `first` is left of `second` on the screen. */
async function leftOf(first: ReturnType<Page["locator"]>, second: ReturnType<Page["locator"]>) {
  const [a, b] = [await first.boundingBox(), await second.boundingBox()];
  return a !== null && b !== null && a.x < b.x;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 11, 3, 14, 8));
});

test("New chat: the close header on a phone, contacts followed first, and the invite row", async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
  await openNewChat(page);
  await expect(chatSheet(page).getByTestId(`person-${bo.accountIdHex}`)).toBeVisible();
  // Dani is followed: first of the contacts once New chat opens again.
  await page.evaluate(async (npub) => {
    const fake = (window as unknown as { fake: FakeBackend }).fake;
    const [scopeId = ""] = fake.calls("knownPeople")[0] ?? [];
    await fake.commands.followUser(scopeId, npub);
  }, dani.npub);
  await chatSheet(page).getByTestId("sheet-close").click();
  await expect(chatSheet(page)).toHaveCount(0);
  await page.getByTestId("new-chat").click();
  const rows = page.getByRole("list", { name: "Contacts" }).getByRole("button");
  await expect(rows.first()).toHaveAttribute("data-testid", `person-${dani.accountIdHex}`);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveAttribute("data-testid", `person-${bo.accountIdHex}`);
  await expect(rows.nth(2)).toHaveAttribute("data-testid", `person-${cleo.accountIdHex}`);

  const close = header(chatSheet(page)).getByTestId("sheet-close");
  const title = header(chatSheet(page)).getByRole("heading", { name: "New chat" });
  await expect(close).toBeVisible();
  if (isDesktop(testInfo)) {
    // A dialog with Close at the end (d-new-chat).
    expect(await leftOf(title, close)).toBe(true);
    await expect(page.getByTestId("new-chat-share-link")).toHaveCount(0);
    await expect(page.getByTestId("new-chat-copy-link")).toHaveText("Copy my invite link");
  } else {
    // The whole screen, under Close and the title (m-new-chat); no handle.
    expect(await leftOf(close, title)).toBe(true);
    await expect(chatSheet(page).locator(".ui-sheet-handle")).toBeHidden();
    const box = await chatSheet(page).boundingBox();
    expect([box?.width, box?.height]).toEqual([390, 844]);
    await expect(page.getByTestId("new-chat-copy-link")).toHaveCount(0);
  }
  await fits(page);
  await shot(page, "new-chat", testInfo);

  // A new one-time invite (#393). The computer's row copies its link and shows it in "Invite people"; the phone's is in Add someone,
  // shared with its words, copied here for want of a share sheet.
  const link = /https:\/\/on\.peoples\.chat\/npub1[a-z0-9]{58}#[\w-]{22}$/;
  if (isDesktop(testInfo)) {
    await page.getByTestId("new-chat-copy-link").click();
    await expect(page.getByTestId("toast")).toContainText("Invite link copied");
    await expect(page.getByTestId("invite-dialog")).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(new RegExp(`^${link.source}`));
    await expect(page.getByTestId("invite-link")).toHaveAttribute("title", copied);
  } else {
    await expect(page.getByTestId("new-chat-share-link")).toHaveCount(0);
    await page.getByTestId("new-chat-add-here").click();
    await page.getByTestId("share-invite-link").click();
    await expect(page.getByTestId("toast")).toContainText("Invite copied");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(new RegExp(`^I am on peoples\\.chat now\\. Tap to chat with me: ${link.source}`));
  }
});

test("New chat before anyone is a contact (5.2.5)", async ({ page }, testInfo) => {
  await openNewChat(page, "people=none");
  const line = page.getByTestId("people-empty");
  await expect(line).toHaveText("Find people by name, scan their code, or send them your link.");
  await expect(page.getByText("No people yet")).toHaveCount(0);
  await expect(page.getByTestId("new-chat-new-group")).toBeVisible();
  await fits(page);
  await shot(page, "new-chat-empty", testInfo);
});

test("New group: New group / N chosen with Close alone, then Name the group with Back alone", async ({ page }, testInfo) => {
  await openNewChat(page);
  await page.getByTestId("new-chat-new-group").click();
  const sheet = groupSheet(page);
  await expect(sheet.getByRole("heading", { name: "New group" })).toBeVisible();
  await expect(sheet.getByText(/chosen$/)).toHaveCount(0);
  await expect(sheet.getByTestId("sheet-back")).toHaveCount(0);
  const close = header(sheet).getByTestId("sheet-close");
  await expect(close).toBeVisible();
  expect(await leftOf(close, header(sheet).getByRole("heading", { name: "New group" }))).toBe(!isDesktop(testInfo));
  for (const who of [dani, bo, cleo]) await sheet.getByTestId(`person-${who.accountIdHex}`).click();
  await expect(sheet.getByText("3 chosen")).toBeVisible();
  await expect(sheet.getByTestId(`chosen-${dani.accountIdHex}`)).toHaveText("Dani");
  await fits(page);
  await shot(page, "new-group-members", testInfo);

  await page.getByTestId("new-group-next").click();
  await expect(sheet.getByRole("heading", { name: "Name the group" })).toBeVisible();
  await expect(sheet.getByTestId("sheet-close")).toHaveCount(0);
  await expect(sheet.getByTestId("sheet-back")).toBeVisible();
  const photo = await sheet.locator(".profile-photo").boundingBox();
  expect([photo?.width, photo?.height]).toEqual([84, 84]);
  await expect(page.getByTestId("group-description")).toBeVisible();
  await page.getByTestId("group-name").fill("Mesh Aarhus");
  await fits(page);
  await shot(page, "new-group-name", testInfo);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-group-people")).toBeVisible();
  await header(sheet).getByTestId("sheet-close").click();
  await expect(sheet).toHaveCount(0);
  await expect(chatSheet(page)).toHaveCount(0);
});
