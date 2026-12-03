// SPDX-License-Identifier: AGPL-3.0-only
// Group details follow MDK's rules: what an admin whose leave is pending is offered, the hand-over list in roster order and
// an admin change shown before MDK answers, at phone and desktop width, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/963/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self, , cy] = fakePeople as [Person, Person, Person];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const trip = groupId("Weekend trip");

type Fake = { fake: FakeBackend; held?: { release(): void } };

async function openDetails(page: Page, group: string, before?: (page: Page) => Promise<void>) {
  await page.goto("/tests/browser/group-lifecycle/index.html");
  await page.getByTestId("chats").waitFor();
  await page.getByTestId(`chat-${group}`).click();
  await before?.(page);
  await page.getByTestId("open-group-details").click();
  await page.getByTestId("group-details").waitFor();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("an admin whose leave is pending is offered no Edit, timer or Step Down", async ({ page }, testInfo) => {
  await openDetails(page, neighbours, (page) =>
    page.evaluate(
      ([account, group]) =>
        (window as unknown as Fake).fake.setGroupLifecycle(account as string, group as string, { leaveRequestedAtMs: 1 }),
      [self.accountIdHex, neighbours],
    ),
  );
  await expect(page.getByTestId(`member-${self.accountIdHex}`)).toContainText("Admin");
  await expect(page.getByTestId("group-details-edit")).toHaveCount(0);
  await expect(page.getByTestId("group-details-step-down")).toHaveCount(0);
  await expect(page.getByTestId("group-details-add-members")).toHaveCount(0);
  expect(await page.getByTestId("group-details-timer").evaluate((row) => row.tagName)).toBe("DIV");
  await shot(page, "details-admin-leaving", testInfo);
  await page.getByTestId("group-lifecycle").scrollIntoViewIfNeeded();
  await shot(page, "details-admin-leaving-foot", testInfo);
});

test("the hand-over list is in roster order", async ({ page }, testInfo) => {
  await openDetails(page, trip);
  await page.getByTestId("group-leave").click();
  const list = page.getByTestId("admin-handoff-candidates");
  await list.waitFor();
  const names = await list.getByRole("radio").allTextContents();
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  await shot(page, "handoff-sorted", testInfo);
});

test("a new admin shows at once, while the change is published", async ({ page }, testInfo) => {
  await openDetails(page, neighbours);
  await page.evaluate(() => {
    const win = window as unknown as Fake;
    win.held = win.fake.hold("promoteAdmin");
  });
  await page.getByTestId(`member-${cy.accountIdHex}-actions`).click();
  await page.getByRole("menuitem", { name: "Make Admin" }).click();
  await expect(page.getByTestId(`member-${cy.accountIdHex}`)).toContainText("Admin");
  await page.getByTestId(`member-${cy.accountIdHex}`).scrollIntoViewIfNeeded();
  await shot(page, "admin-optimistic", testInfo);
  await page.evaluate(() => (window as unknown as Fake).held?.release());
  await expect(page.getByTestId(`member-${cy.accountIdHex}`)).toContainText("Admin");
});
