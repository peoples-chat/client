// SPDX-License-Identifier: AGPL-3.0-only
// The note to self of a new profile (#395, board 7.1.8), in the app as main.tsx starts it: made at sign-up, pinned with
// the bookmark and its hint, written in like any chat, and without calls, Add members or Leave. White Noise has none.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { pastBringPeople } from "./signUp";

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
});

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/395/${name}-${project.name}.png`, animations: "disabled" });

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

/** A new install and a new profile; the chat list it opens with. */
async function newProfile(page: Page, search: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/?new${search}`);
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Nora Vind");
  await page.getByTestId("continue").click();
  await pastBringPeople(page);
  await expect(page.getByTestId("shell")).toBeVisible();
}

/** The rows of the list: their test ids are the chats' ids. */
const rows = (page: Page) => page.getByTestId(/^chat-[0-9a-f]{32,}$/);

test("a new profile has its note to self, pinned beside the first steps", async ({ page }, testInfo) => {
  const errors = watch(page);
  const desktop = isDesktop(testInfo);
  await newProfile(page, desktop ? "" : "&phone");
  // Made once: one row, however the sign-up went.
  await expect(rows(page)).toHaveCount(1);
  const row = rows(page).first();
  await expect(row).toContainText("Note to self");
  await expect(row.getByTestId("row-preview-text")).toHaveText("Write yourself a note, a link or a photo");
  await expect(row.getByLabel("Pinned")).toBeVisible();
  await expect(row.locator(".ui-avatar-green")).toBeVisible();
  await expect(page.getByTestId("first-invite")).toBeVisible();
  await expect(page.getByTestId("first-link")).toHaveCount(desktop ? 0 : 1);
  await fits(page);
  await shot(page, "list", testInfo);

  // Its row's menu: no Leave.
  await row.click({ button: "right" });
  const actions = page.getByTestId(desktop ? "chat-menu" : "chat-actions");
  await expect(actions.getByTestId("action-mute")).toBeVisible();
  await expect(actions.getByTestId("action-leave")).toHaveCount(0);
  await shot(page, "row-actions", testInfo);
  await page.keyboard.press("Escape");
  await expect(actions).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the note to self is written in like any chat, without calls, Add members or Leave", async ({ page }, testInfo) => {
  const errors = watch(page);
  const desktop = isDesktop(testInfo);
  await newProfile(page, desktop ? "" : "&phone");
  await rows(page).first().click();

  // The system line as drawn, and a composer with text, photos and voice.
  await expect(page.getByTestId("note-to-self-line")).toHaveText(
    "Only you can see this chat. It is on all your linked devices.",
  );
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await expect(page.getByTestId("attach-button")).toBeVisible();
  await expect(page.getByTestId("voice-mic")).toBeVisible();
  for (const call of ["chat-call-group", "chat-call-video", "chat-call-voice"]) {
    await expect(page.getByTestId(call)).toHaveCount(0);
  }
  await fits(page);
  await shot(page, "chat-empty", testInfo);

  await page.getByTestId("composer-text").fill("Buy oat milk");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("conversation").getByText("Buy oat milk")).toBeVisible();
  await expect(page.getByTestId("note-to-self-line")).toBeVisible();
  await shot(page, "chat", testInfo);

  // Its details: the bookmark and the title, no calls, no Add members, no Leave.
  await page.getByTestId("open-group-details").click();
  const details = page.getByTestId("group-details");
  await expect(details).toBeVisible();
  await expect(page.getByTestId("group-details-name")).toHaveText("Note to self");
  await expect(details.getByTestId("group-details-mute")).toBeVisible();
  for (const absent of [
    "group-details-add-members",
    "group-leave",
    "group-details-step-down",
    "chat-details-voice",
    "chat-details-video",
  ]) {
    await expect(page.getByTestId(absent)).toHaveCount(0);
  }
  await fits(page);
  await shot(page, "details", testInfo);
  expect(errors).toEqual([]);
});

test("an ordinary group still offers its call", async ({ page }) => {
  // The contrast to the note above: the same fake, a group with others (m-group-chat).
  await page.goto("/");
  await page.getByText("Weekend trip").click();
  await expect(page.getByTestId("chat-call-group")).toBeVisible();
});

test.describe("on a Danish system", () => {
  test.use({ locale: "da-DK" });

  test("the note to self is called and described in Danish", async ({ page }, testInfo) => {
    test.skip(isDesktop(testInfo) || testInfo.project.name.endsWith("dark"), "one size is enough for the words");
    await newProfile(page, "&phone");
    const row = rows(page).first();
    await expect(row).toContainText("Note til mig selv");
    await expect(row.getByTestId("row-preview-text")).toHaveText("Skriv dig en note, et link eller et foto");
    await shot(page, "list-da", testInfo);
    await row.click();
    await expect(page.getByTestId("note-to-self-line")).toHaveText(
      "Kun du kan se denne chat. Den er på alle dine forbundne enheder.",
    );
  });
});
