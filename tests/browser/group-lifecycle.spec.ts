// SPDX-License-Identifier: AGPL-3.0-only
// Leaving, handing over, ending, the recovery card and quarantined groups, at phone and desktop width, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/233/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self] = fakePeople as [Person];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const trip = groupId("Weekend trip");
const bookClub = groupId("Book club");
const running = groupId("Running group");

/** Nothing is wider than the window, and nothing in the details, a card or a sheet is cut off at the side. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".group-details, .lifecycle-cards, .ui-modal, .quarantined-row")].some(
      (box) => box.scrollWidth > box.clientWidth,
    ),
  );
  expect(wide).toBe(false);
}

const load = (page: Page, query = "") => page.goto(`/tests/browser/group-lifecycle/index.html?${query}`);

async function openChat(page: Page, group: string, query = "") {
  await load(page, query);
  await page.getByTestId("chats").waitFor();
  // A chat that was left is in its own view.
  if (group === running) {
    await page.getByTestId("more-filters").click();
    await page.getByRole("menuitem", { name: "Left" }).click();
  }
  await page.getByTestId(`chat-${group}`).click();
}

const applyState = (page: Page, state: string) =>
  page.evaluate((name) => (window as unknown as { applyState(state: string): void }).applyState(name), state);

async function openDetails(page: Page, group: string, query = "") {
  await openChat(page, group, query);
  await page.getByTestId("open-group-details").click();
  await page.getByTestId("group-lifecycle").scrollIntoViewIfNeeded();
}

async function openQuarantined(page: Page, query: string) {
  await load(page, query);
  await page.getByTestId(page.viewportSize()?.width === 390 ? "open-settings" : "rail-settings").click();
  await page.getByTestId("settings-quarantined").click();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("leaving asks first, with the group's name", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openDetails(page, bookClub);
  await expect(page.getByTestId("group-leave")).toContainText("Leave Group");
  await fits(page);
  await shot(page, "details-member", testInfo);
  await page.getByTestId("group-leave").click();
  await expect(page.getByTestId("leave-confirm")).toContainText("Leave “Book club”?");
  await shot(page, "leave-confirm", testInfo);
  // The keyboard reaches the answer, and Escape is the cancel.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("leave-confirm")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the only admin picks who takes over", async ({ page }, testInfo) => {
  await openDetails(page, trip);
  await expect(page.getByTestId("group-lifecycle-note")).toContainText("You'll pick who takes over");
  await shot(page, "details-last-admin", testInfo);
  await page.getByTestId("group-leave").click();
  await expect(page.getByTestId("admin-handoff")).toBeVisible();
  await expect(page.getByTestId("admin-handoff-confirm")).toBeDisabled();
  await fits(page);
  await shot(page, "handoff-empty", testInfo);
  await page.getByTestId("admin-handoff-candidates").getByRole("radio").first().click();
  await expect(page.getByTestId("admin-handoff-confirm")).toBeEnabled();
  await shot(page, "handoff-chosen", testInfo);
});

test("a hand-over that failed is said", async ({ page }, testInfo) => {
  await openDetails(page, trip, "fail=promoteAdmin:NotGroupAdmin");
  await page.getByTestId("group-leave").click();
  await page.getByTestId("admin-handoff-candidates").getByRole("radio").first().click();
  await page.getByTestId("admin-handoff-confirm").click();
  await expect(page.getByTestId("leave-alert")).toContainText("Couldn't hand over admin");
  await shot(page, "handoff-failed", testInfo);
});

test("a chat that was left is removed from this device", async ({ page }, testInfo) => {
  await openDetails(page, running);
  await expect(page.getByTestId("group-remove-local")).toBeVisible();
  await shot(page, "details-left", testInfo);
  await page.getByTestId("group-remove-local").click();
  await expect(page.getByTestId("delete-confirm")).toContainText("Delete “Running group” from this device?");
  await shot(page, "delete-confirm", testInfo);
});

test("ending a group", async ({ page }, testInfo) => {
  await openDetails(page, neighbours);
  await expect(page.getByTestId("group-end")).toBeEnabled();
  await shot(page, "details-admin", testInfo);
  await page.getByTestId("group-end").click();
  await expect(page.getByTestId("end-confirm")).toContainText("End this group?");
  await shot(page, "end-confirm", testInfo);
  await page.getByTestId("end-confirm").getByRole("button", { name: "End Group" }).click();
  await expect(page.getByTestId("disband-pending")).toContainText("Ending group…");
  await page.getByTestId("disband-pending").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "ending", testInfo);
});

test("an end that members' apps hold back, one that failed, and one that ended", async ({ page }, testInfo) => {
  await openDetails(page, neighbours, "state=blockers");
  await expect(page.getByTestId("group-end")).toBeDisabled();
  await expect(page.getByTestId("group-lifecycle")).toContainText("1 member must update peoples.chat");
  await shot(page, "end-blocked", testInfo);
  await openDetails(page, neighbours, "state=failed");
  await expect(page.getByTestId("disband-failed")).toContainText("no longer an admin");
  await shot(page, "end-failed", testInfo);
  await openDetails(page, neighbours);
  await applyState(page, "ended");
  await expect(page.getByTestId("disband-disbanded")).toContainText("Group ended");
  await page.getByTestId("group-remove-local").scrollIntoViewIfNeeded();
  await shot(page, "ended", testInfo);
});

test("a leave that cannot finish, in the details and above the chat", async ({ page }, testInfo) => {
  await openChat(page, trip);
  await applyState(page, "blocked");
  await expect(page.getByTestId("chat-blocked-leave")).toBeVisible();
  await fits(page);
  await shot(page, "chat-blocked-leave", testInfo);
  await page.getByTestId("open-group-details").click();
  await page.getByTestId("blocked-leave").scrollIntoViewIfNeeded();
  await shot(page, "details-blocked-leave", testInfo);
  await page.getByTestId("blocked-leave-cancel").click();
  await expect(page.getByTestId("blocked-leave")).toHaveCount(0);
});

test("the recovery card and the rejoin offer", async ({ page }, testInfo) => {
  await openChat(page, neighbours, "state=recovery");
  await expect(page.getByTestId("sync-parked")).toBeVisible();
  await expect(page.getByTestId("commit-refused")).toContainText("relay.example refused");
  await expect(page.getByTestId("group-recovery")).toContainText("Unable to restore group synchronization.");
  await fits(page);
  await shot(page, "recovery-card", testInfo);
  await page.getByTestId(`review-rejoin-${"ab".repeat(32)}`).click();
  await expect(page.getByTestId("rejoin-sheet")).toContainText("Rejoin Group?");
  await expect(page.getByTestId("rejoin-inviter-key")).toContainText("npub1");
  await fits(page);
  await shot(page, "rejoin-sheet", testInfo);
  await page.getByTestId("rejoin-confirm").click();
  await expect(page.getByTestId("rejoin-sheet")).toHaveCount(0);
  await page.getByTestId("sync-parked-action").click();
  await expect(page.getByTestId("sync-parked")).toHaveCount(0);
  await page.getByTestId("commit-refused-action").click();
  await expect(page.getByTestId("commit-refused")).toHaveCount(0);
});

test("the recovery card when the status cannot be read, and an ending group", async ({ page }, testInfo) => {
  await openChat(page, neighbours, "fail=groupRecoveryStatus:Runtime");
  await expect(page.getByTestId("group-recovery-error")).toContainText("Couldn’t check group recovery.");
  await shot(page, "recovery-error", testInfo);
  await openChat(page, neighbours);
  await applyState(page, "ending");
  await expect(page.getByTestId("group-ending-notice")).toContainText("This group is ending.");
  await shot(page, "chat-ending", testInfo);
});

test("quarantined groups", async ({ page }, testInfo) => {
  await openQuarantined(page, "state=quarantined");
  await expect(page.getByTestId(`quarantined-${"11".repeat(16)}`)).toBeVisible();
  await expect(page.getByTestId(`quarantined-${"33".repeat(16)}-retry`)).toHaveCount(0);
  await fits(page);
  await shot(page, "quarantined", testInfo);
  await page.getByTestId(`quarantined-${"22".repeat(16)}-retry`).click();
  await expect(page.getByTestId(`quarantined-${"22".repeat(16)}-status`)).toContainText("remains quarantined");
  await shot(page, "quarantined-still", testInfo);
  await page.getByTestId(`quarantined-${"11".repeat(16)}-retry`).click();
  await expect(page.getByTestId(`quarantined-${"11".repeat(16)}`)).toHaveCount(0);
});

test("quarantined groups: none, loading and a failed read", async ({ page }, testInfo) => {
  await openQuarantined(page, "");
  await expect(page.getByText("No Quarantined Groups")).toBeVisible();
  await shot(page, "quarantined-empty", testInfo);
  await openQuarantined(page, "hold=quarantinedGroups");
  await expect(page.getByTestId("quarantined-groups").getByTestId("loading-state")).toBeVisible();
  await shot(page, "quarantined-loading", testInfo);
  await openQuarantined(page, "fail=quarantinedGroups:Runtime");
  await expect(page.getByTestId("quarantined-load-failed")).toBeVisible();
  await shot(page, "quarantined-error", testInfo);
});

// whitenoise-ios/whitenoise-ios/Core/AppState.swift: a change MDK gave up is a toast, and acknowledged once shown.
interface Fake {
  calls(name: string): string[][];
  emit(name: string, payload: unknown): void;
}
const fake = (page: Page) => ({
  acknowledged: () =>
    page.evaluate(() =>
      (window as unknown as { fake: Fake }).fake
        .calls("acknowledgeChangeNotDelivered")
        .map(([, group, commit]) => `${group}/${commit}`),
    ),
  raise: (groupIdHex: string, commitIdHex: string) =>
    page.evaluate(
      ([accountIdHex, group, commit]) =>
        (window as unknown as { fake: Fake }).fake.emit("groupNoticeRaised", {
          accountIdHex,
          groupIdHex: group,
          notice: { type: "changeNotDelivered", commitIdHex: commit, intentKind: "remove_members", reason: "refused" },
        }),
      [self.accountIdHex, groupIdHex, commitIdHex],
    ),
});

test("a change that was not delivered, from before the app listened and as it happens", async ({ page }, testInfo) => {
  const shot959 = (name: string) =>
    page.screenshot({ path: `evidence/959/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await load(page, "state=notDelivered");
  await page.getByTestId("chats").waitFor();
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Invitation not sent");
  await expect(toast).toContainText("It didn't reach any of the group's relays. Check your connection, then try again.");
  await fits(page);
  await shot959("not-delivered-at-start");
  await expect.poll(fake(page).acknowledged).toEqual([`${trip}/c1`]);

  await fake(page).raise(bookClub, "c2");
  await expect(toast).toContainText("Member not removed");
  await expect(toast).toContainText("The group's relays refused it. Check the chat, then try again.");
  await shot959("not-delivered-live");
  await expect.poll(fake(page).acknowledged).toEqual([`${trip}/c1`, `${bookClub}/c2`]);
});
