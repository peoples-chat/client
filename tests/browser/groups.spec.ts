// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/231/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self, bo, , dani] = fakePeople as [Person, Person, Person, Person];
const choir = seedChats(self.accountIdHex).find(({ row }) => row.title === "Choir")?.row.groupIdHex ?? "";

const sheet = (page: Page) => page.getByTestId("new-group-sheet");
const person = (page: Page, { accountIdHex }: { accountIdHex: string }) =>
  sheet(page).getByTestId(`person-${accountIdHex}`);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".new-chat-list, .conversation, .invitation-answer, .ui-modal")].some((box) => box.scrollWidth > box.clientWidth),
  );
  expect(wide).toBe(false);
}

async function openGroup(page: Page, query = "") {
  await page.goto(`/tests/browser/groups/index.html?${query}`);
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-new-group").click();
  await expect(sheet(page)).toBeVisible();
}

async function openSetup(page: Page, query = "") {
  await openGroup(page, query);
  await person(page, dani).click();
  await person(page, bo).click();
  await page.getByTestId("new-group-next").click();
  await expect(page.getByTestId("new-group-setup")).toBeVisible();
}

async function openInvitation(page: Page, query = "") {
  await page.goto(`/tests/browser/groups/index.html?${query}`);
  await page.getByTestId(`chat-${choir}`).click();
  await expect(page.getByTestId("invitation")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("choosing the people", async ({ page }, testInfo) => {
  await openGroup(page);
  await expect(person(page, bo)).toBeVisible();
  await shot(page, "people", testInfo);
  await person(page, dani).click();
  await person(page, bo).click();
  await expect(sheet(page).getByText("2 chosen")).toBeVisible();
  await expect(person(page, bo)).toBeChecked();
  await fits(page);
  await shot(page, "people-chosen", testInfo);
  const box = await sheet(page).boundingBox();
  expect(box?.width).toBe(isDesktop(testInfo) ? 440 : 390);
  if (!isDesktop(testInfo)) expect(box?.height).toBe(844);
});

test("searching for people", async ({ page }, testInfo) => {
  await openGroup(page);
  await sheet(page).getByTestId("people-search").fill("example.com");
  await expect(person(page, bo)).toHaveText("BMBo Marsh");
  await expect(page.getByTestId("people-searching")).toHaveCount(0);
  await fits(page);
  await shot(page, "search", testInfo);
  await sheet(page).getByTestId("people-search").fill("nobody like that");
  await expect(page.getByText("No Results for “nobody like that”")).toBeVisible();
  await shot(page, "search-none", testInfo);
  await sheet(page).getByTestId("people-search").fill(bo.npub);
  // The chip has the first name, as the design's (m-group-new-members), and the whole name as its label.
  await expect(page.getByTestId(`chosen-${bo.accountIdHex}`)).toContainText("Bo");
  await expect(page.getByTestId(`chosen-${bo.accountIdHex}`)).toHaveAccessibleName("Remove Bo Marsh");
});

test("people who are loading, failed or none", async ({ page }, testInfo) => {
  await openGroup(page, "hold=knownPeople");
  await expect(sheet(page).getByTestId("loading-state")).toBeVisible();
  await shot(page, "people-loading", testInfo);
  await openGroup(page, "fail=knownPeople:StorageBusy");
  await expect(sheet(page).getByTestId("people-load-failed")).toBeVisible();
  await fits(page);
  await shot(page, "people-failed", testInfo);
  await openGroup(page, "people=none");
  await expect(sheet(page).getByTestId("people-empty")).toBeVisible();
  await fits(page);
  await shot(page, "people-none", testInfo);
});

test("naming the group and making it", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openSetup(page);
  await shot(page, "name-empty", testInfo);
  await page.getByTestId("group-name").fill("Mesh Aarhus");
  await page.getByTestId("group-description").fill("Where the next repeaters go");
  await page.getByTestId("group-timer").click();
  await fits(page);
  await shot(page, "timer", testInfo);
  await page.getByTestId("timer-86400").click();
  await expect(page.getByTestId("group-timer")).toContainText("1 day");
  await fits(page);
  await shot(page, "name", testInfo);
  await page.getByTestId("create-group").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Mesh Aarhus");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await shot(page, "created", testInfo);
  expect(errors).toEqual([]);
});

test("a group without members", async ({ page }, testInfo) => {
  await openGroup(page);
  await page.getByTestId("new-group-next").click();
  await expect(page.getByTestId("create-group")).toBeDisabled();
  await expect(page.getByText("You can add members after creating the group.")).toBeVisible();
  await fits(page);
  await shot(page, "name-alone", testInfo);
});

test("a photo", async ({ page }, testInfo) => {
  await openSetup(page);
  await page.getByTestId("photo-file").setInputFiles("src-tauri/icons/128x128.png");
  await expect(page.getByTestId("crop-image")).toBeVisible();
  await fits(page);
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toHaveCount(0);
  await shot(page, "name-photo", testInfo);
});

test("a group that is being made", async ({ page }, testInfo) => {
  await openSetup(page, "hold=createGroup");
  await page.getByTestId("create-group").click();
  await expect(page.getByTestId("sheet-back")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeVisible();
  await shot(page, "creating", testInfo);
});

test("a group that could not be made, and one without somebody", async ({ page }, testInfo) => {
  await openSetup(page);
  const status = (who: string, value: Parameters<FakeBackend["setMemberStatus"]>[1]) =>
    page.evaluate(
      ([id, state]) => (window as unknown as { fake: FakeBackend }).fake.setMemberStatus(id, state),
      [who, value] as const,
    );
  await status(dani.accountIdHex, "obsoleteKeyPackage");
  await status(bo.accountIdHex, "missingKeyPackage");
  await page.getByTestId("create-group").click();
  await expect(page.getByTestId("new-group-error")).toContainText("Bo Marsh can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
  await fits(page);
  await shot(page, "create-failed", testInfo);
  await status(dani.accountIdHex, "selected");
  await page.getByTestId("create-group").click();
  await expect(page.getByText("Couldn't add this person")).toBeVisible();
  await expect(page.getByTestId("chat-title")).toBeVisible();
  await shot(page, "created-without", testInfo);
});

test("a new group with the keyboard", async ({ page }, testInfo) => {
  await openGroup(page);
  await expect(person(page, dani)).toBeVisible();
  if (isDesktop(testInfo)) await expect(sheet(page).getByTestId("people-search")).toBeFocused();
  await person(page, dani).focus();
  await page.keyboard.press("Space");
  await expect(person(page, dani)).toBeChecked();
  await expect(person(page, dani)).toBeFocused();
  await page.getByRole("button", { name: "Remove Dani Roe" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-group-people")).toBeFocused();
  await person(page, dani).focus();
  await page.keyboard.press("Space");
  await page.getByTestId("new-group-next").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("group-name").focus();
  await page.keyboard.type("Choir two");
  // Enter in the name makes no group.
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeVisible();
  await page.getByTestId("sheet-back").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-group-people")).toBeVisible();
  // The first step has Close alone (m-group-new-members): it leaves New chat as well.
  await expect(sheet(page).getByTestId("sheet-back")).toHaveCount(0);
  await sheet(page).getByTestId("sheet-close").focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("new-chat-sheet")).toHaveCount(0);
  await expect(page.getByTestId("new-chat")).toBeFocused();
});

test("an invitation, and accepting it", async ({ page }, testInfo) => {
  await openInvitation(page);
  await expect(page.getByTestId("invitation-text")).toHaveText("Bo Marsh invited you to Choir · 4 members");
  await expect(page.getByTestId("invitation-prompt")).toBeVisible();
  await fits(page);
  await shot(page, "invitation", testInfo);
  await page.getByTestId("decline-invitation").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("accept-invitation")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("invitation")).toHaveCount(0);
  // The heading around the title, which is the button to the details (#982).
  await expect(page.locator("h2.chat-pane-heading")).toBeFocused();
  await shot(page, "accepted", testInfo);
});

test("an invitation with messages", async ({ page }, testInfo) => {
  await openInvitation(page);
  await expect(page.getByTestId("invitation-prompt")).toBeVisible();
  await page.evaluate(
    (id) =>
      (window as unknown as { fake: FakeBackend }).fake.receiveMessage(
        id,
        "Hi Emil, Astrid gave me your link. Can I add you to the mesh planning group?",
      ),
    choir,
  );
  await expect(page.getByText("Hi Emil, Astrid gave me your link.")).toBeVisible();
  await fits(page);
  await shot(page, "invitation-messages", testInfo);
});

test("an invitation that is loading, failed or being answered", async ({ page }, testInfo) => {
  await openInvitation(page, "hold=openConversationWindow&hold=groupConversationSnapshot");
  // The messages load in the conversation, over the answer.
  await expect(page.getByTestId("conversation").getByTestId("loading-state")).toBeVisible();
  await expect(page.getByTestId("invitation")).toBeVisible();
  await shot(page, "invitation-loading", testInfo);
  await openInvitation(page, "fail=openConversationWindow:StorageBusy");
  await expect(page.getByText("Couldn't load conversation")).toBeVisible();
  await fits(page);
  await shot(page, "invitation-failed", testInfo);
  await openInvitation(page, "hold=acceptGroupInvite");
  await page.getByTestId("accept-invitation").click();
  await expect(page.getByTestId("decline-invitation")).toBeDisabled();
  await shot(page, "invitation-accepting", testInfo);
  await openInvitation(page, "fail=acceptGroupInvite:AccountSessionBusy");
  await page.getByTestId("accept-invitation").click();
  await expect(page.getByText("Couldn't accept invitation")).toBeVisible();
  await fits(page);
  await shot(page, "invitation-accept-failed", testInfo);
});

test("declining", async ({ page }, testInfo) => {
  await openInvitation(page);
  await page.getByTestId("decline-invitation").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveCount(0);
  await expect(page.getByTestId(`chat-${choir}`)).toHaveCount(0);
  await shot(page, "declined", testInfo);
});

test("declining as an admin", async ({ page }, testInfo) => {
  await openInvitation(page, "admin");
  await page.getByTestId("decline-invitation").click();
  await expect(page.getByRole("alertdialog", { name: "Decline this request?" })).toBeVisible();
  await fits(page);
  await shot(page, "decline-admin", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("invitation")).toHaveCount(0);
  await openInvitation(page, "admin=only");
  await expect(page.getByTestId("invitation-text")).toHaveText(/^You're the only admin of this group/);
  await expect(page.getByTestId("decline-invitation")).toHaveCount(0);
  await fits(page);
  await shot(page, "decline-only-admin", testInfo);
});
