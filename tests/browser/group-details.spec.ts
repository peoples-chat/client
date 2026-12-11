// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/232/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self, bo, cy, dani] = fakePeople as [Person, Person, Person, Person];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const bookClub = groupId("Book club");

const details = (page: Page) => page.getByTestId("group-details");
const member = (page: Page, person: Person) => page.getByTestId(`member-${person.accountIdHex}`);
const sheet = (page: Page) => page.getByTestId("member-sheet");
/** A tap on a member opens their sheet (5.3.20). */
async function openMember(page: Page, person: Person) {
  await member(page, person).click();
  await expect(sheet(page)).toBeVisible();
}

/** Nothing is wider or taller than the window, and nothing in the details or a sheet is cut off at the side. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".group-details, .group-details-form, .ui-modal")].some(
      (box) => box.scrollWidth > box.clientWidth,
    ),
  );
  expect(wide).toBe(false);
}

async function open(page: Page, group = neighbours, query = "") {
  await page.goto(`/tests/browser/group-details/index.html?${query}`);
  await page.getByTestId(`chat-${group}`).click();
  await page.getByTestId("open-group-details").click();
}

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("an admin's details", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await expect(details(page)).toBeVisible();
  await expect(page.getByTestId("group-details-name")).toHaveText("Neighbours");
  await expect(page.getByTestId("group-details-timer")).toContainText("Off");
  await expect(member(page, self)).toContainText("You");
  await expect(member(page, self)).toContainText("Admin");
  // Beside the conversation on a desktop, in its place on a phone.
  await expect(page.getByTestId("main")).toBeVisible({ visible: isDesktop(testInfo) });
  await fits(page);
  await shot(page, "details-admin", testInfo);
  await openMember(page, cy);
  await sheet(page).getByTestId("member-sheet-promote").click();
  await expect(member(page, cy)).toContainText("Admin");
  await expect(page.getByTestId("toast")).toContainText("Made admin");
  await shot(page, "made-admin", testInfo);
  expect(errors).toEqual([]);
});

test("removing a member and stepping down ask first", async ({ page }, testInfo) => {
  await open(page);
  await openMember(page, dani);
  await sheet(page).getByTestId("member-sheet-remove").click();
  await expect(page.getByTestId("remove-confirm")).toBeVisible();
  await fits(page);
  await shot(page, "remove-confirm", testInfo);
  await page.getByTestId("remove-confirm").getByText("Remove from group").click();
  await expect(member(page, dani)).toHaveCount(0);
  await page.getByTestId("group-details-step-down").click();
  await expect(page.getByTestId("step-down-confirm")).toBeVisible();
  await shot(page, "step-down-confirm", testInfo);
  await page.getByTestId("step-down-confirm").getByRole("button", { name: "Step down" }).click();
  await expect(page.getByTestId("group-details-edit")).toHaveCount(0);
  await expect(page.getByText("Only admins can add or manage members.")).toBeVisible();
});

test("a member who is not an admin", async ({ page }, testInfo) => {
  await open(page, bookClub);
  await expect(page.getByTestId("group-details-description")).toHaveText("One book a month");
  await expect(page.getByTestId("group-details-edit")).toHaveCount(0);
  await fits(page);
  await shot(page, "details-member", testInfo);
});

test("many members: search, and See all on a phone", async ({ page }, testInfo) => {
  await open(page, neighbours, "members=many");
  if (isDesktop(testInfo)) {
    // The desktop column lists them all (d-group).
    await expect(page.getByTestId("group-members").getByTestId(/^member-[0-9a-f]{64}$/)).toHaveCount(12);
    await expect(page.getByTestId("members-see-all")).toHaveCount(0);
  } else {
    await expect(page.getByTestId("members-see-all")).toContainText("See all 12 members");
  }
  await fits(page);
  await shot(page, "members-many", testInfo);
  await page.getByTestId("member-search").fill("østergaard");
  await expect(page.getByTestId("group-members").getByText("Mikkel Østergaard")).toBeVisible();
  await shot(page, "members-search", testInfo);
  await page.getByTestId("member-search").fill("nobody");
  await expect(page.getByTestId("members-no-match")).toBeVisible();
  await shot(page, "members-no-match", testInfo);
});

test("members named as the timeline names them, and one fewer after a decline (#972)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/972/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await open(page, neighbours, "names=none");
  await expect(page.getByTestId("group-details-name")).toHaveText("Neighbours");
  // The details had no names: each is found on this device, none is a key.
  for (const person of [bo, cy, dani]) {
    const name = await page.evaluate(
      async (id) => {
        const answer = await (window as unknown as { fake: { commands: { personProfile(id: string): Promise<{ status: string; data?: { displayName?: string | null } }> } } }).fake.commands.personProfile(id);
        return answer.data?.displayName ?? null;
      },
      person.accountIdHex,
    );
    expect(name).not.toBeNull();
    await expect(member(page, person)).toContainText(name ?? "");
  }
  await expect(page.getByTestId("group-details-count")).toHaveText("4 members");
  await fits(page);
  await evidence("details-names");
  // Dani declined: the leave is committed, and the details count three.
  await page.evaluate(
    ({ account, group, leaver }) =>
      (window as unknown as { fake: { commitLeave(a: string, g: string, m: string): void } }).fake.commitLeave(account, group, leaver),
    { account: self.accountIdHex, group: neighbours, leaver: dani.accountIdHex },
  );
  await expect(page.getByTestId("group-details-count")).toHaveText("3 members");
  await expect(member(page, dani)).toHaveCount(0);
  if (isDesktop(testInfo)) await expect(page.getByTestId("chat-secondary")).toContainText("3 members");
  await fits(page);
  await evidence("details-after-decline");
});

test("in the design's shape (#984)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/984/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await expect(page.getByTestId("group-details-count")).toHaveText("4 members");
  // Voice and Video first, now that groups have calls (m-group-details, #1013).
  await expect(page.locator(".group-details .profile-round")).toHaveText(["Voice", "Video", "Unmute", "Search"]);
  await expect(page.getByTestId("group-details-edit")).toBeVisible();
  await expect(page.getByTestId("group-details-media")).toHaveText("Media, links and files");
  await fits(page);
  await evidence("details-top");
  await page.getByTestId("group-details-add-members").scrollIntoViewIfNeeded();
  await evidence("details-members");
  // The end of the page: one Group admin section, Advanced opened on the Group ID, and Leave group last.
  await page.getByTestId("group-details-advanced").click();
  await expect(page.getByText("Group ID")).toBeVisible();
  await page.getByTestId("group-leave").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("group-admin")).toContainText("Group admin");
  await expect(page.getByTestId("group-leave")).toHaveText("Leave group");
  await fits(page);
  await evidence("details-end");
  // A member who is no admin: no pencil and no Group admin section.
  await open(page, bookClub);
  await expect(page.getByTestId("group-details-edit")).toHaveCount(0);
  await expect(page.getByTestId("group-admin")).toHaveCount(0);
  await page.getByTestId("group-leave").scrollIntoViewIfNeeded();
  await fits(page);
  await evidence("details-member");
  // Many members: all of them in the desktop column, six and See all on a phone.
  await open(page, neighbours, "members=many");
  await page.getByTestId("group-members").scrollIntoViewIfNeeded();
  await fits(page);
  await evidence("details-many");
  expect(errors).toEqual([]);
});

test("a tap on a member opens the member sheet (#985)", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/985/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  // No "…" button on any row.
  await expect(page.getByTestId(/^member-[0-9a-f]{64}-actions$/)).toHaveCount(0);
  await expect(page.getByTestId("group-members").getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
  await page.getByTestId("group-members").scrollIntoViewIfNeeded();
  await evidence("members");
  // A member, seen by an admin: Message, View profile, Make admin, Remove from group.
  await openMember(page, cy);
  await expect(sheet(page).getByRole("heading")).toHaveText(await member(page, cy).locator(".ui-row-label").innerText());
  await expect(sheet(page).locator(".ui-row-label")).toHaveText(["Message", "View profile", "Make admin", "Remove from group"]);
  await fits(page);
  await evidence("sheet-member");
  await page.keyboard.press("Escape");
  // Another admin: Remove as admin.
  await openMember(page, bo);
  await expect(sheet(page).locator(".ui-row-label")).toHaveText(["Message", "View profile", "Remove as admin", "Remove from group"]);
  await fits(page);
  await evidence("sheet-admin");
  // View profile: the profile over the details, the sheet gone.
  await sheet(page).getByTestId("member-sheet-profile").click();
  await expect(page.getByTestId("profile-sheet")).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await evidence("profile");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("profile-sheet")).toHaveCount(0);
  // Message: the chat with them.
  await openMember(page, dani);
  const name = await member(page, dani).locator(".ui-row-label").innerText();
  await sheet(page).getByTestId("member-sheet-message").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  await evidence("message");
  // A member who is no admin is offered Message and View profile only.
  await open(page, bookClub);
  await openMember(page, bo);
  await expect(sheet(page).locator(".ui-row-label")).toHaveText(["Message", "View profile"]);
  await fits(page);
  await evidence("sheet-not-admin");
  expect(errors).toEqual([]);
});

test("loading and failing", async ({ page }, testInfo) => {
  await open(page, neighbours, "hold=groupConversationSnapshot");
  await expect(page.getByTestId("details").getByTestId("loading-state")).toBeVisible();
  await shot(page, "details-loading", testInfo);
  await open(page, neighbours, "fail=groupConversationSnapshot:StorageBusy");
  await expect(page.getByTestId("details").getByTestId("error-state")).toBeVisible();
  await fits(page);
  await shot(page, "details-failed", testInfo);
});

test("editing the name, description and picture", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("group-details-edit").click();
  const sheet = page.getByTestId("edit-group-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("edit-group-save")).toBeDisabled();
  await fits(page);
  await shot(page, "edit", testInfo);
  await page.getByTestId("edit-group-name").fill("");
  await expect(page.getByTestId("edit-group-save")).toBeDisabled();
  await page.getByTestId("edit-group-name").fill("Neighbours at 12");
  await page.getByTestId("edit-group-description").fill("The lift, the bins and the summer party");
  await shot(page, "edit-changed", testInfo);
  await page.getByTestId("edit-group-save").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("group-details-name")).toHaveText("Neighbours at 12");
  await expect(page.getByTestId("group-details-description")).toHaveText("The lift, the bins and the summer party");
  await shot(page, "edited", testInfo);
});

test("setting and removing the group picture", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("group-details-set-image").click();
  const sheet = page.getByTestId("edit-group-sheet");
  await sheet.getByTestId("photo-file").setInputFiles("src-tauri/icons/128x128.png");
  await expect(page.getByTestId("crop-image")).toBeVisible();
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("crop")).toHaveCount(0);
  await expect(sheet.locator(".profile-photo img")).toBeVisible();
  await fits(page);
  await shot(page, "edit-picture-chosen", testInfo);
  await page.getByTestId("edit-group-save").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Group image updated");
  await expect(page.getByTestId("group-details-set-image")).toHaveCount(0);
  await expect(page.locator(".group-details-identity img")).toBeVisible();
  await fits(page);
  await shot(page, "details-picture", testInfo);
  // Now there is one, the camera opens a menu that can remove it.
  await page.getByTestId("group-details-edit").click();
  await sheet.getByTestId("photo").click();
  await expect(page.getByRole("menuitem", { name: "Remove photo" })).toBeVisible();
  await shot(page, "edit-picture-menu", testInfo);
  await page.getByRole("menuitem", { name: "Remove photo" }).click();
  await page.getByTestId("edit-group-save").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Group image removed");
  await expect(page.getByTestId("group-details-set-image")).toBeVisible();
});

test("a failed save says why", async ({ page }, testInfo) => {
  await open(page, neighbours, "fail=updateGroupProfile:NotGroupAdmin");
  await page.getByTestId("group-details-edit").click();
  await page.getByTestId("edit-group-name").fill("Street");
  await page.getByTestId("edit-group-save").click();
  await expect(page.getByTestId("edit-group-error")).toHaveText("Only admins can manage group members.");
  await fits(page);
  await shot(page, "edit-failed", testInfo);
});

test("the disappearing-messages timer", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("group-details-timer").click();
  const sheet = page.getByTestId("timer-sheet");
  await expect(sheet).toBeVisible();
  await fits(page);
  await shot(page, "timer", testInfo);
  await sheet.getByRole("radio", { name: "Custom" }).click();
  await page.getByTestId("timer-custom-value").fill("10");
  await sheet.getByRole("button", { name: "Seconds" }).click();
  await expect(sheet).toContainText("Enter a duration between 30 seconds and 365 days.");
  await fits(page);
  await shot(page, "timer-custom-invalid", testInfo);
  await sheet.getByRole("radio", { name: "1 day" }).click();
  await page.getByTestId("timer-save").click();
  await expect(page.getByTestId("prune-confirm")).toContainText("Everything older than 1 day will be deleted immediately.");
  await shot(page, "timer-confirm", testInfo);
  await page.getByTestId("prune-confirm").getByText("Set timer").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("group-details-timer")).toContainText("1 day");
  await shot(page, "timer-set", testInfo);
});

test("a group that may be behind asks before a change", async ({ page }, testInfo) => {
  await open(page, neighbours, "fail=promoteAdmin:GroupCatchingUp");
  await openMember(page, cy);
  await sheet(page).getByTestId("member-sheet-promote").click();
  await expect(page.getByTestId("advisory-prompt")).toContainText("This chat may be out of date");
  await fits(page);
  await shot(page, "advisory", testInfo);
  await page.getByTestId("advisory-prompt").getByRole("button", { name: "Wait" }).click();
  await expect(page.getByTestId("group-details-error")).toHaveText(
    "Group not changed. Try again once this chat has synced.",
  );
  await shot(page, "advisory-waited", testInfo);
});

test("works with the keyboard alone", async ({ page }) => {
  await page.goto("/tests/browser/group-details/index.html");
  await page.getByTestId(`chat-${neighbours}`).click();
  await page.getByTestId("open-group-details").focus();
  await page.keyboard.press("Enter");
  await expect(details(page)).toBeVisible();
  // A member's row opens their sheet; Escape closes it and gives the focus back to the row.
  await member(page, cy).focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(member(page, cy)).toBeFocused();
  await page.getByTestId("group-details-timer").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("timer-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("timer-sheet")).toHaveCount(0);
  await expect(page.getByTestId("group-details-timer")).toBeFocused();
});

test("a group's notifications: all messages, only mentions or nothing", async ({ page }, testInfo) => {
  const evidence = (name: string) =>
    page.screenshot({ path: `evidence/939/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await open(page, bookClub);
  const row = page.getByTestId("chat-notifications");
  await expect(row).toContainText("On");
  await fits(page);
  await evidence("group-notifications-row");
  await row.click();
  const sheet = page.getByTestId("chat-notifications-sheet");
  await expect(sheet.getByRole("radio", { name: "All messages" })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("radio", { name: "Only mentions" }).click();
  await expect(sheet.getByRole("radio", { name: "Only mentions" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("chat-notifications-footer")).toContainText("Mentions in muted chats");
  await fits(page);
  await evidence("group-notifications-sheet");
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Mentions");
  // A muted chat reads as Nothing, as the list's bell says.
  await page.getByTestId("chat-notifications").click();
  await sheet.getByRole("radio", { name: "Nothing" }).click();
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Muted");
});
