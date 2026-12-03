// SPDX-License-Identifier: AGPL-3.0-only
// Add members to an existing group (#924), on the group-details page of the fake back end.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";
import type { FakeBackend, Gate } from "../../src/backend/fake";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/924/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self, bo, , dani, eli] = fakePeople as [Person, Person, Person, Person, Person];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const bookClub = groupId("Book club");

type Window = { fake: FakeBackend; gate?: Gate };

/** Nothing is wider or taller than the window, and nothing in the details or a sheet is cut off at the side. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".group-details, .ui-modal")].some((box) => box.scrollWidth > box.clientWidth),
  );
  expect(wide).toBe(false);
}

async function open(page: Page, group = neighbours) {
  await page.goto("/tests/browser/group-details/index.html");
  await page.getByTestId(`chat-${group}`).click();
  await page.getByTestId("open-group-details").click();
  await expect(page.getByTestId("group-details")).toBeVisible();
}

const sheet = (page: Page) => page.getByTestId("add-members-sheet");
const search = (page: Page, text: string) => page.getByTestId("add-members-search").fill(text);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
});

test("an admin adds people, and hears who could not be added", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  // Dani leaves the group, so that two people can be added; Dani has no key package, Eli has one.
  await page.getByTestId(`member-${dani.accountIdHex}-actions`).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByTestId("remove-confirm").getByText("Remove from Group").click();
  await expect(page.getByTestId(`member-${dani.accountIdHex}`)).toHaveCount(0);
  await page.evaluate(
    ([danielId, eliId]) => {
      const { fake } = window as unknown as Window;
      fake.setMemberStatus(danielId as string, "missingKeyPackage");
      fake.setMemberStatus(eliId as string, "selected");
    },
    [dani.accountIdHex, eli.accountIdHex],
  );
  const row = page.getByTestId("group-details-add-members");
  await row.scrollIntoViewIfNeeded();
  await expect(row).toHaveText("Add members");
  // "Member removed" goes first.
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 10_000 });
  await fits(page);
  await shot(page, "details-add-members", testInfo);

  await row.click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText("0 selected");
  await expect(page.getByTestId(`person-${dani.accountIdHex}`)).toBeVisible();
  await expect(page.getByTestId(`person-${bo.accountIdHex}`)).toHaveCount(0);
  await expect(page.getByTestId("add-members-invite")).toBeDisabled();
  await fits(page);
  await shot(page, "sheet", testInfo);

  await search(page, bo.npub);
  await expect(page.getByTestId("people-excluded")).toHaveText("That profile is already in this group.");
  await shot(page, "already-member", testInfo);

  await search(page, "");
  await page.getByTestId(`person-${dani.accountIdHex}`).click();
  await search(page, eli.npub);
  await expect(page.getByTestId(`chosen-${eli.accountIdHex}`)).toBeVisible();
  await expect(sheet(page)).toContainText("2 selected");
  await fits(page);
  await shot(page, "chosen", testInfo);

  await page.evaluate(() => {
    const target = window as unknown as Window;
    target.gate = target.fake.hold("inviteMembers");
  });
  await page.getByTestId("add-members-invite").click();
  await expect(page.getByTestId("add-members-invite")).toHaveText("Inviting…");
  await expect(page.getByTestId("add-members-invite")).toHaveAttribute("aria-busy", "true");
  await shot(page, "inviting", testInfo);
  await page.evaluate(() => (window as unknown as Window).gate?.release());

  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Couldn't add this person");
  await expect(page.getByTestId("toast")).toContainText("Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
  await expect(page.getByTestId(`member-${eli.accountIdHex}`)).toBeVisible();
  await page.getByTestId(`member-${eli.accountIdHex}`).scrollIntoViewIfNeeded();
  await shot(page, "left-out", testInfo);
  expect(errors).toEqual([]);
});

test("nobody could be added: the sheet stays and says why", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("group-details-add-members").click();
  // Eli has published no key package.
  await search(page, eli.npub);
  await expect(page.getByTestId(`chosen-${eli.accountIdHex}`)).toBeVisible();
  await page.getByTestId("add-members-invite").click();
  await expect(page.getByTestId("add-members-error")).toHaveText("This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
  await expect(sheet(page)).toBeVisible();
  await fits(page);
  await shot(page, "nobody-added", testInfo);
});

test("a member who is not an admin is not offered it", async ({ page }, testInfo) => {
  await open(page, bookClub);
  const note = page.getByText("Only admins can add or manage members.");
  await note.scrollIntoViewIfNeeded();
  await expect(page.getByTestId("group-details-add-members")).toHaveCount(0);
  await fits(page);
  await shot(page, "not-admin", testInfo);
});
