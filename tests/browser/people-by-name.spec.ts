// SPDX-License-Identifier: AGPL-3.0-only
// #981: people by name, not by key, on boards 1.4.3, 1.6.5, 1.6.6, 1.6.7, 1.5.8 and 2.1.4 (5.2.6–5.2.8), at both widths,
// light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { seedChats } from "../../src/backend/fake/chats";
import { fakePeople } from "../../src/backend/fake/fixtures";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/981/${name}-${project.name}.png`, animations: "disabled" });
type Person = (typeof fakePeople)[number];
const [self, bo, cleo, dani] = fakePeople as [Person, Person, Person, Person];
const neighbours = seedChats(self.accountIdHex).find(({ row }) => row.title === "Neighbours")?.row.groupIdHex ?? "";
const cant = (who: string) => `${who} can't get messages in peoples.chat yet. Ask them to open the app, or invite them.`;

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll(".new-chat-list, .group-details, .ui-modal, .composer-people")].some(
      (box) => box.scrollWidth > box.clientWidth,
    ),
  );
  expect(wide).toBe(false);
}

async function newChat(page: Page, query = "") {
  await page.goto(`/tests/browser/people/index.html?actions&${query}`);
  await page.getByTestId("new-chat").click();
  await expect(page.getByRole("dialog", { name: "New chat" })).toBeVisible();
}

const person = (page: Page, { accountIdHex }: Person) => page.getByTestId(`person-${accountIdHex}`);
const search = (page: Page) => page.getByTestId("people-search");

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 11, 3, 14, 8));
});

test("New chat lists people by name only (1.4.3, 2.1.4)", async ({ page }, testInfo) => {
  await newChat(page);
  await expect(person(page, bo)).toHaveText("BMBo Marsh");
  await expect(page.getByTestId("new-chat-list")).not.toContainText("npub1");
  await expect(page.getByTestId("person-second-line")).toHaveCount(0);
  await fits(page);
  await shot(page, "new-chat", testInfo);
  await search(page).fill("example.com");
  await expect(person(page, bo)).toHaveText("BMBo Marsh");
  await expect(page.getByTestId("people-searching")).toHaveCount(0);
  await shot(page, "new-chat-search", testInfo);
});

test("two of one name get a second line: the address, or how many chats (5.2.6)", async ({ page }, testInfo) => {
  await newChat(page, "twins");
  await expect(person(page, bo).getByTestId("person-second-line")).toHaveText("bo@example.com");
  await expect(person(page, cleo).getByTestId("person-second-line")).toHaveText("In 2 chats with you");
  await expect(person(page, dani).getByTestId("person-second-line")).toHaveCount(0);
  await fits(page);
  await shot(page, "same-name", testInfo);
});

test("a key that names nobody, and a pasted key that names somebody (5.2.7)", async ({ page }, testInfo) => {
  await newChat(page);
  await search(page).fill("nobody@example.com");
  await expect(page.getByTestId("people-no-profile")).toHaveText("We couldn't find anyone with that. Check the name or link.");
  await fits(page);
  await shot(page, "not-found", testInfo);
  // Pasting a key still works: the person is found, and shown by name.
  await search(page).fill(`nostr:${bo.npub}`);
  await expect(person(page, bo)).toHaveText("BMBo Marsh");
  await shot(page, "pasted-key", testInfo);
});

test("somebody who can't get messages yet (5.2.8)", async ({ page }, testInfo) => {
  await newChat(page);
  await page.evaluate((id) => (window as unknown as { fake: FakeBackend }).fake.setMemberStatus(id, "missingInboxRoute"), dani.accountIdHex);
  await person(page, dani).click();
  const card = page.getByTestId("start-prompt-invite");
  await expect(card).toContainText(cant("Dani Roe"));
  await expect(card.getByTestId("share-invite")).toHaveText("Invite Dani Roe");
  await expect(card).not.toContainText(/relay|key package/i);
  await fits(page);
  await shot(page, "cant-get-messages", testInfo);
});

test("New group: people and members by name (1.6.5, 1.6.6)", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/groups/index.html");
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-new-group").click();
  const sheet = page.getByTestId("new-group-sheet");
  await sheet.getByTestId(`person-${dani.accountIdHex}`).click();
  await sheet.getByTestId(`person-${bo.accountIdHex}`).click();
  await expect(sheet).not.toContainText("npub1");
  await fits(page);
  await shot(page, "new-group-members", testInfo);
  await page.getByTestId("new-group-next").click();
  await expect(page.getByTestId("new-group-setup")).toBeVisible();
  await expect(sheet.getByTestId(`member-${dani.accountIdHex}`)).toHaveText("DRDani Roe");
  await expect(sheet).not.toContainText("npub1");
  await fits(page);
  await shot(page, "new-group-name", testInfo);
});

test("group details: members by name (1.6.7)", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/group-details/index.html");
  await page.getByTestId(`chat-${neighbours}`).click();
  await page.getByTestId("open-group-details").click();
  const members = page.getByTestId("group-members");
  await expect(members.getByTestId(`member-${bo.accountIdHex}`)).toBeVisible();
  await expect(members).not.toContainText("npub1");
  await members.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "group-details", testInfo);
});

test("the people to mention, by name", async ({ page }, testInfo) => {
  await page.goto(`/tests/browser/composer/index.html?chat=${encodeURIComponent("Weekend trip")}`);
  await page.getByTestId("chat-Weekend trip").click();
  const text = page.getByTestId("composer-text");
  await expect(text).toBeEnabled();
  await text.click();
  await text.pressSequentially("Hi @");
  const people = page.getByRole("listbox", { name: "People to mention" });
  await expect(people.getByRole("option").first()).toBeVisible();
  await expect(people).not.toContainText("npub1");
  await fits(page);
  await shot(page, "mentions", testInfo);
});

test("Message info shows no key (1.5.8)", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.goto(`/tests/browser/actions/index.html?chat=${encodeURIComponent("Book club")}`);
  await page.getByTestId("open-chat").click();
  await page.evaluate(() => {
    const [, ana] = window.people;
    const content = "Are you coming?";
    const contentTokens = {
      blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content }] }],
      truncated: false,
      blankLinesBefore: [0],
    };
    window.fake.receiveEvent(window.group, { timeline: { sender: ana, plaintext: content, contentTokens } });
  });
  const message = page.getByTestId("action-row").filter({ hasText: "Are you coming?" });
  await message.getByTestId("bubble").click({ button: "right" });
  await page.getByTestId("action-info").click();
  const sheet = page.getByRole("dialog", { name: "Message info" });
  // #988 (5.2.19): the bubble says who sent it; no key anywhere.
  await expect(sheet.getByTestId("info-sent")).toBeVisible();
  await expect(sheet).not.toContainText("npub1");
  await fits(page);
  await shot(page, "message-info", testInfo);
});
