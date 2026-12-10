// SPDX-License-Identifier: AGPL-3.0-only
// #460: a profile opened from a link, for somebody the profile has no chat with, offers Message and Add to contacts
// (docs/invite-links.md, decision 3), from a cold start and while the app runs. The app still starting is in
// src/features/lock/lock.test.tsx, where the back end's answers can be held.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/460/${name}-${project.name}.png`, animations: "disabled" });
/** Somebody none of the device's profiles has a chat with. */
const stranger = fakePeople[4]?.npub ?? "";
const goto = (page: Page, link: string, testInfo: TestInfo) =>
  page.goto(`/tests/browser/lock/index.html?link=${encodeURIComponent(link)}${isDesktop(testInfo) ? "&computer" : "&phone=android"}`);

async function offersAChat(page: Page) {
  const sheet = page.getByTestId("profile-sheet");
  await expect(sheet.getByTestId("profile-message")).toBeVisible();
  await expect(sheet.getByTestId("profile-message")).toHaveText("Message");
  await expect(sheet.getByTestId("follow")).toContainText("Add to contacts");
  await expect(sheet.getByTestId("follow")).toBeEnabled();
  return sheet;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

for (const [name, link] of [
  ["app link", `peopleschat://${stranger}`],
  ["web link", `https://on.peoples.chat/${stranger}`],
] as const) {
  test(`a ${name} from a cold start opens the profile with Message and Add to contacts`, async ({ page }, testInfo) => {
    await goto(page, link, testInfo);
    await offersAChat(page);
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body")].every((box) => box.scrollWidth <= box.clientWidth),
    );
    expect(overflow).toBe(true);
    if (name === "web link") await shot(page, "profile-from-link", testInfo);
  });
}

test("a link that comes while the app runs opens the profile with Message and Add to contacts", async ({ page }, testInfo) => {
  await page.goto(`/tests/browser/lock/index.html?${isDesktop(testInfo) ? "computer" : "phone=android"}`);
  await expect(page.getByTestId("shell")).toBeVisible();
  await page.evaluate((npub) => {
    Object.assign(window.backend.commands, { takeOpenedLink: async () => `peopleschat://${npub}` });
    window.backend.emit("linkOpened", {});
  }, stranger);
  await offersAChat(page);
});
