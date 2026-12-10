// SPDX-License-Identifier: AGPL-3.0-only
// The chat list of a new account in the app as main.tsx starts it (m-chats-first, #973): "Invite" shares a new invite
// link (#393), "Add someone who is here" opens that screen (#392), and on a phone "Link your computer" opens the linked
// devices. White Noise has no such screen.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { pastBringPeople } from "./signUp";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/973/${name}-${project.name}.png`, animations: "disabled" });
const invited = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/393/${name}-${project.name}.png`, animations: "disabled" });
/** A one-time invite link (docs/invite-protocol.md). */
const inviteLink = /^https:\/\/on\.peoples\.chat\/npub1[a-z0-9]{58}#[\w-]{22}$/;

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
  await expect(page.getByTestId("first-invite")).toBeVisible();
}

test("the first steps of a new profile lead to an invite link and the linked devices", async ({ page }, testInfo) => {
  const errors = watch(page);
  const desktop = isDesktop(testInfo);
  await newProfile(page, desktop ? "" : "&phone");
  // Its one chat is its note to self (#395): the first steps stay beside it.
  await expect(page.getByText("Note to self")).toHaveCount(1);
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  // "Use peoples.chat on your computer" is for a phone (#396).
  await expect(page.getByTestId("first-link")).toHaveCount(desktop ? 0 : 1);
  await fits(page);
  await shot(page, "first-run", testInfo);

  // A new one-time invite (#393): "Invite people" on a computer; on a phone the system's share sheet.
  await page.getByTestId("first-invite-action").click();
  if (desktop) {
    const dialog = page.getByTestId("invite-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("invite-link")).toHaveAttribute("title", inviteLink);
    await expect(dialog.getByTestId("qr-code")).toBeVisible();
    await fits(page);
    await invited(page, "invite-dialog", testInfo);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } else {
    // `&phone` has the fake's share sheet, which takes it without a word; the words are tested in invites.test.tsx. A new
    // profile's first invite ends on "Invite sent" (#409).
    await page.getByTestId("invite-sent-done").click();
    await expect(page.getByTestId("invite-sent")).toHaveCount(0);
    await expect(page.getByTestId("first-invite-action")).toBeEnabled();
    await expect(page.getByTestId("invite-dialog")).toHaveCount(0);
    await expect(page.getByTestId("toast")).toHaveCount(0);
  }
  await expect(page.getByTestId("first-invite")).toBeVisible();

  // "Add someone who is here", with a one-time invite link (#392).
  await page.getByTestId("first-add").click();
  const here = page.getByTestId("add-here");
  await expect(here).toBeVisible();
  await expect(here.getByText("Nora Vind")).toBeVisible();
  await expect(here.getByTestId("invite-code")).toHaveAttribute("data-state", "ready");
  await page.screenshot({ path: `evidence/392/first-steps-add-here-${testInfo.project.name}.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(here).toHaveCount(0);

  if (!desktop) {
    await page.getByTestId("first-link").click();
    await expect(page.getByTestId("page-devices")).toBeVisible();
    await shot(page, "link-your-computer", testInfo);
  }
  expect(errors).toEqual([]);
});

test("a phone with chats does not show the first steps", async ({ page }) => {
  await page.goto("/?phone");
  await expect(page.getByText("Weekend trip")).toBeVisible();
  await expect(page.getByTestId("first-invite")).toHaveCount(0);
  await expect(page.getByTestId("first-link")).toHaveCount(0);
});
