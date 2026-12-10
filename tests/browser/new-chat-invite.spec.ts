// SPDX-License-Identifier: AGPL-3.0-only
// #401: the dead ends of New chat end in an invite (7.6.2): a name that finds nobody, somebody who can't get messages
// yet (5.2.8), and an empty New chat. A key that finds nobody keeps its line.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/401/${name}-${project.name}.png`, animations: "disabled" });
const [, , , dani] = fakePeople;
if (!dani) throw new Error("The fake knows too few people");
const search = (page: Page) => page.getByTestId("people-search");

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/people/index.html?${query}`);
  await page.getByTestId("new-chat").click();
  await expect(page.getByRole("dialog", { name: "New chat" })).toBeVisible();
}

/** Nothing sticks out of the screen, or of the list. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() => {
      const list = document.querySelector("[data-testid=new-chat-list]");
      return list === null || list.scrollWidth <= list.clientWidth;
    }),
  ).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("a name that finds nobody", async ({ page }, testInfo) => {
  await open(page, "actions");
  await search(page).fill("Mikkel");
  const block = page.getByTestId("people-not-here");
  await expect(block.getByRole("heading")).toHaveText("Mikkel is not here yet");
  await expect(block).toContainText("Send Mikkel your invite link. The moment they join, you land in a chat together.");
  await expect(block.getByTestId("share-invite")).toHaveText("Invite Mikkel");
  // A phone scans their code; a computer shows its own in the rows above.
  await expect(block.getByTestId("scan-their-code")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await fits(page);
  await shot(page, "name-not-found", testInfo);
});

test("a key that finds nobody keeps its line", async ({ page }, testInfo) => {
  await open(page, "actions");
  await search(page).fill("npub1zzz");
  await expect(page.getByText("No results for “npub1zzz”")).toBeVisible();
  await expect(page.getByTestId("share-invite")).toHaveCount(0);
  await search(page).fill("nobody@example.com");
  await expect(page.getByTestId("people-no-profile")).toBeVisible();
  await expect(page.getByTestId("share-invite")).toHaveCount(0);
  await fits(page);
  await shot(page, "address-not-found", testInfo);
});

test("somebody who can't get messages yet", async ({ page }, testInfo) => {
  await open(page, "actions");
  await page.evaluate(
    (id) => (window as unknown as { fake: FakeBackend }).fake.setMemberStatus(id, "missingKeyPackage"),
    dani.accountIdHex,
  );
  await page.getByTestId(`person-${dani.accountIdHex}`).click();
  const card = page.getByTestId("start-prompt-invite");
  await expect(card.getByTestId("share-invite")).toHaveText("Invite Dani Roe");
  await expect(card.getByTestId("scan-their-code")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await fits(page);
  await shot(page, "cant-get-messages", testInfo);
});

test("an empty New chat", async ({ page }, testInfo) => {
  await open(page, "people=none&actions");
  await expect(page.getByTestId("people-empty")).toBeVisible();
  await expect(page.getByTestId("share-invite")).toHaveText("Invite");
  await expect(page.getByTestId("scan-their-code")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await fits(page);
  await shot(page, "empty", testInfo);
});
