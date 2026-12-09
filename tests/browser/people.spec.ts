// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/228/${name}-${project.name}.png`, animations: "disabled" });
const close = (page: Page) => page.locator(".ui-modal-close button");
const [, bo, , dani, eli] = fakePeople;
if (!bo || !dani || !eli) throw new Error("The fake knows too few people");
const person = (page: Page, { accountIdHex }: { accountIdHex: string }) => page.getByTestId(`person-${accountIdHex}`);
const search = (page: Page) => page.getByTestId("people-search");

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/people/index.html?${query}`);
  await page.getByTestId("new-chat").click();
  await expect(page.getByRole("dialog", { name: "New chat" })).toBeVisible();
}

/** Nothing sticks out of the screen, or of the list. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  expect(
    await page.evaluate(() => {
      const list = document.querySelector("[data-testid=new-chat-list]");
      return list === null || list.scrollWidth <= list.clientWidth;
    }),
  ).toBe(true);
}

async function setStatus(page: Page, who: { accountIdHex: string }, status: Parameters<FakeBackend["setMemberStatus"]>[1]) {
  await page.evaluate(
    ([id, value]) => (window as unknown as { fake: FakeBackend }).fake.setMemberStatus(id, value),
    [who.accountIdHex, status] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The same times in every picture.
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("the people, and the rows above them", async ({ page }, testInfo) => {
  await open(page, "actions");
  await expect(page.getByRole("list", { name: "Contacts" }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByText("New group")).toBeVisible();
  await expect(page.getByText(isDesktop(testInfo) ? "Show my QR code" : "Scan a QR code")).toBeVisible();
  await fits(page);
  await shot(page, "people", testInfo);
  // It is a whole screen on a phone, and a dialog on a desktop.
  const box = await page.getByTestId("new-chat-sheet").boundingBox();
  expect(box?.width).toBe(isDesktop(testInfo) ? 440 : 390);
  if (!isDesktop(testInfo)) expect(box?.height).toBe(844);
});

test("the app has the button, and a tap starts a chat", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByTestId("new-chat").click();
  await person(page, dani).click();
  await expect(page.getByTestId("new-chat-sheet")).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
  await fits(page);
  await shot(page, "started", testInfo);
  expect(errors).toEqual([]);
});

test("searching", async ({ page }, testInfo) => {
  await open(page);
  await search(page).fill("example.com");
  await expect(person(page, bo)).toHaveText("BMBo Marsh");
  await expect(page.getByTestId("people-searching")).toHaveCount(0);
  await fits(page);
  await shot(page, "search", testInfo);
  // A name that finds nobody ends in an invite (#401); a key keeps its line.
  await search(page).fill("nobody like that");
  await expect(page.getByTestId("people-not-here")).toContainText("nobody like that is not here yet");
  await search(page).fill("npub1zzz");
  await expect(page.getByText("No Results for “npub1zzz”")).toBeVisible();
  await fits(page);
  await shot(page, "search-none", testInfo);
});

for (const state of ["running", "incomplete", "failed"]) {
  test(`a search that is ${state}`, async ({ page }, testInfo) => {
    await open(page, `search=${state}`);
    await search(page).fill("bo");
    const note = { running: "people-searching", incomplete: "people-incomplete", failed: "people-search-failed" }[state] ?? "";
    await expect(page.getByTestId(note)).toBeVisible();
    await fits(page);
    await shot(page, `search-${state}`, testInfo);
  });
}

test("an address, a key and oneself", async ({ page }, testInfo) => {
  await open(page);
  await search(page).fill("bo@example.com");
  await expect(page.getByRole("img", { name: "Verified address" })).toBeVisible();
  await fits(page);
  await shot(page, "address", testInfo);
  await search(page).fill(eli.npub);
  await expect(person(page, eli)).toContainText("npub1");
  await fits(page);
  await shot(page, "key", testInfo);
  await search(page).fill("nobody@example.com");
  await expect(page.getByTestId("people-no-profile")).toBeVisible();
  await shot(page, "address-unknown", testInfo);
  await search(page).fill(fakePeople[0]?.npub ?? "");
  await expect(page.getByTestId("people-excluded")).toBeVisible();
  await shot(page, "self", testInfo);
});

test("an address that is looked up, and cannot be", async ({ page }, testInfo) => {
  await open(page, "hold=resolveRecipient");
  await search(page).fill("bo@example.com");
  await expect(page.getByTestId("people-resolving")).toBeVisible();
  await shot(page, "address-resolving", testInfo);
  await open(page, "refuse=resolveRecipient");
  await search(page).fill("bo@example.com");
  await expect(page.getByTestId("people-identifier-failed")).toBeVisible();
  await fits(page);
  await shot(page, "address-failed", testInfo);
});

test("loading, failed and empty", async ({ page }, testInfo) => {
  await open(page, "hold=knownPeople");
  await expect(page.getByTestId("new-chat-list").getByTestId("loading-state")).toBeVisible();
  await shot(page, "loading", testInfo);
  await open(page, "fail=knownPeople:StorageBusy");
  await expect(page.getByTestId("people-load-failed")).toBeVisible();
  await fits(page);
  await shot(page, "load-failed", testInfo);
  await open(page, "people=none");
  await expect(page.getByTestId("people-empty")).toBeVisible();
  await fits(page);
  await shot(page, "empty", testInfo);
  await open(page, "people=none&actions");
  await expect(page.getByTestId("people-empty")).toHaveText("Find people by name, scan their code, or send them your link.");
});

test("somebody who cannot be reached", async ({ page }, testInfo) => {
  await open(page);
  await setStatus(page, dani, "missingKeyPackage");
  await person(page, dani).click();
  await expect(page.getByTestId("start-prompt-invite")).toBeFocused();
  await expect(close(page)).toBeEnabled();
  await expect(page.getByTestId("start-prompt-invite")).toContainText("Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them.");
  await fits(page);
  await shot(page, "invite", testInfo);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Dismiss" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("share-invite")).toBeFocused();
});

test("somebody whose app is outdated", async ({ page }, testInfo) => {
  await open(page);
  await setStatus(page, dani, "obsoleteKeyPackage");
  await person(page, dani).click();
  await expect(page.getByTestId("start-prompt-error")).toContainText("Dani Roe needs to update their app");
  await expect(close(page)).toBeEnabled();
  await fits(page);
  await shot(page, "outdated", testInfo);
  await setStatus(page, dani, "selected");
  await page.getByTestId("retry-start").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
});

test("a chat that is being started", async ({ page }, testInfo) => {
  await open(page, "hold=startDirectConversation");
  await person(page, dani).click();
  await expect(page.getByRole("img", { name: "Starting chat…" })).toBeVisible();
  await expect(close(page)).toBeDisabled();
  await shot(page, "starting", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-chat-sheet")).toBeVisible();
});

test("the chats with a person", async ({ page }, testInfo) => {
  await open(page, "chats=two");
  await person(page, bo).click();
  const chooser = page.getByRole("dialog", { name: "Conversations with Bo Marsh" });
  await expect(chooser.getByRole("listitem")).toHaveCount(2);
  await fits(page);
  await shot(page, "chooser", testInfo);
  await page.keyboard.press("Escape");
  await expect(chooser).toHaveCount(0);
  await expect(person(page, bo)).toBeFocused();
  await page.keyboard.press("Enter");
  await chooser.getByRole("button", { name: /Conversation/ }).click();
  await expect(page.getByTestId("chat-title")).toHaveText("Ana");
});

test("many people, to the last", async ({ page }, testInfo) => {
  await open(page, "people=200");
  const rows = page.getByRole("list", { name: "Contacts" }).getByRole("listitem");
  await expect(rows).toHaveCount(60);
  await expect(async () => {
    await rows.last().scrollIntoViewIfNeeded();
    await expect(page.getByText("Person 200")).toBeVisible({ timeout: 200 });
  }).toPass();
  await expect(search(page)).toBeInViewport();
  await fits(page);
  await shot(page, "many", testInfo);
});

test("with the keyboard", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/people/index.html");
  await page.getByTestId("new-chat").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-chat-sheet")).toBeVisible();
  // The keyboard of a phone stays away until the field is chosen.
  if (isDesktop(testInfo)) await expect(search(page)).toBeFocused();
  else await expect(search(page)).not.toBeFocused();
  await search(page).focus();
  await page.keyboard.type("dani");
  await expect(person(page, dani)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Clear search" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(person(page, dani)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-title")).toHaveText("Dani Roe");
});
