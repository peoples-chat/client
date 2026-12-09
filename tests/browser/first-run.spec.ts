// SPDX-License-Identifier: AGPL-3.0-only
// The chat list of a new account in the app as main.tsx starts it (m-chats-first, #973): "Invite" shows the own code,
// and on a phone "Link your computer" opens the linked devices. White Noise has no such screen.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/973/${name}-${project.name}.png`, animations: "disabled" });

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
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("first-invite")).toBeVisible();
}

test("the first steps of a new profile lead to the own code and the linked devices", async ({ page }, testInfo) => {
  const errors = watch(page);
  const desktop = isDesktop(testInfo);
  await newProfile(page, desktop ? "" : "&phone");
  // Its one chat is its note to self (#395): the first steps stay beside it.
  await expect(page.getByText("Note to self")).toHaveCount(1);
  await expect(page.getByText("No chats yet")).toHaveCount(0);
  // "Link your computer" is for a phone; a computer is the bigger screen it talks of.
  await expect(page.getByTestId("first-link")).toHaveCount(desktop ? 0 : 1);
  await fits(page);
  await shot(page, "first-run", testInfo);

  await page.getByTestId("first-invite-action").click();
  const share = page.getByTestId("share-profile");
  await expect(share).toBeVisible();
  await expect(share.getByText("Nora Vind")).toBeVisible();
  await shot(page, "invite-own-code", testInfo);
  await page.keyboard.press("Escape");
  await expect(share).toHaveCount(0);
  await expect(page.getByTestId("first-invite")).toBeVisible();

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
