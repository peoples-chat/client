// SPDX-License-Identifier: AGPL-3.0-only
// The chat list on day one (#396, boards 7.1.7, 7.2.4 and 7.1.12), in the app as main.tsx starts it: never "No chats
// yet", one card about people, "Get set up" while the note to self is the only chat, and a computer's pane that brings
// people. White Noise has no such screen.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { FakeBackend } from "../../src/backend/fake";
import { pastBringPeople } from "./signUp";

type WithFake = { fake: FakeBackend };

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/396/${name}-${project.name}.png`, animations: "disabled" });

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** A new install, a new profile, and its chat list. */
async function newProfile(page: Page, search: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/?new${search}`);
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Nora Vind");
  await page.getByTestId("continue").click();
  await pastBringPeople(page);
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByText("Note to self")).toHaveCount(1);
}

test("day one: the card about people, Get set up, and on a computer the pane", async ({ page }, testInfo) => {
  const errors = watch(page);
  const desktop = isDesktop(testInfo);
  await newProfile(page, desktop ? "" : "&phone");
  const card = page.getByTestId("first-invite");
  await expect(card.getByTestId("first-invite-title")).toHaveText("Bring your people");
  await expect(card.getByTestId("first-invite-action")).toHaveText("Invite");
  await expect(page.getByTestId("get-set-up")).toContainText("Get set up");
  await expect(page.getByTestId("first-add")).toHaveText("Add someone who is here");
  await expect(page.getByTestId("first-link")).toHaveCount(desktop ? 0 : 1);
  if (desktop) {
    const pane = page.getByTestId("bring-people-pane");
    await expect(pane).toContainText("Bring your people");
    await expect(pane.getByTestId("pane-copy-link")).toHaveText("Copy my invite link");
    await expect(pane.getByTestId("pane-show-code")).toHaveText("Show my code");
    await expect(pane.getByTestId("pane-link-phone")).toHaveText("Link my phone");
  }
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  await fits(page);
  await shot(page, "day-one", testInfo);

  // An invite goes out: on a phone to the share sheet, on a computer in "Invite people".
  await card.getByTestId("first-invite-action").click();
  if (desktop) {
    await expect(page.getByTestId("invite-link")).toBeVisible();
    await page.getByTestId("invite-done").click();
    await expect(page.getByTestId("invite-dialog")).toHaveCount(0);
  } else {
    // A new profile's first invite ends on "Invite sent" (#409).
    await page.getByTestId("invite-sent-done").click();
    await expect(page.getByTestId("invite-sent")).toHaveCount(0);
  }
  await expect(card.getByTestId("first-invite-title")).toHaveText("Your invite is out");
  await expect(card.getByTestId("first-invite-hint")).toHaveText("Whoever opens it lands here. 7 days left.");
  await expect(card.getByTestId("first-invite-action")).toHaveText("Share again");
  await fits(page);
  await shot(page, "invite-out", testInfo);

  // Somebody opens it: a chat with them, "Get set up" ends, and the card asks for more.
  await page.evaluate(async () => {
    const { fake } = window as unknown as WithFake;
    const scopeId = String(fake.calls("openChatListWindow")[0]?.[0]);
    const answer = await fake.commands.invites(scopeId);
    const token = answer.status === "ok" ? (answer.data[0]?.token ?? "") : "";
    fake.inviting.join(token, "7".repeat(64));
  });
  await expect(card.getByTestId("first-invite-title")).toHaveText("Bring more of your people");
  await expect(card.getByTestId("first-invite-hint")).toHaveText("Send a link to the next one.");
  await expect(page.getByTestId("get-set-up")).toHaveCount(0);
  if (desktop) await expect(page.getByTestId("bring-people-pane")).toHaveCount(0);
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  await fits(page);
  await shot(page, "joined", testInfo);
  expect(errors).toEqual([]);
});

test("a computer's pane opens Invite people with the code", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "the pane is a computer's");
  await newProfile(page, "");
  await page.getByTestId("pane-show-code").click();
  const dialog = page.getByTestId("invite-dialog");
  await expect(dialog.getByTestId("qr-code")).toBeVisible();
  await fits(page);
  await shot(page, "pane-show-code", testInfo);
  await page.getByTestId("invite-done").click();
  await page.getByTestId("pane-link-phone").click();
  await expect(page.getByTestId("page-devices")).toBeVisible();
});

test("Add someone who is here opens that screen, with a one-time invite in its code (#392)", async ({ page }, testInfo) => {
  await newProfile(page, isDesktop(testInfo) ? "" : "&phone");
  await page.getByTestId("first-add").click();
  await expect(page.getByTestId("add-here").getByTestId("invite-code")).toHaveAttribute("data-state", "ready");
});
