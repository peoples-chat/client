// SPDX-License-Identifier: AGPL-3.0-only
// Switching profile in one tap (#529): the own picture on the chat list opens the profiles, and the settings home has
// "Switch profile" under the profile row while there is another. At both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/529/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

const open = (page: Page, accounts: number) => page.goto(`/tests/browser/settings/index.html?accounts=${accounts}`);

/** The Chats section of the profile named, its list in view. */
async function expectChatsOf(page: Page, name: string, testInfo: TestInfo) {
  await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
  await expect(page.getByTestId("switcher")).toHaveCount(0);
  await expect(page.getByTestId("chats")).toBeVisible();
  await expect(page.getByTestId("chat-list-profile")).toHaveAccessibleName(new RegExp(`^${name}: profiles and settings`));
  if (!isDesktop(testInfo)) await expect(page.getByTestId("main")).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the picture on the chat list opens the switcher, and a switch lands on that profile's chats", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, 3);
  const picture = page.getByTestId("chat-list-profile");
  await expect(picture).toBeVisible();
  // The header's on a phone; the top of the sidebar, above the title, on a computer.
  const list = page.getByTestId("list");
  await expect(list.getByTestId("chat-list-profile")).toBeVisible();
  const header = (await list.locator(".list-header").boundingBox())!;
  const box = (await picture.boundingBox())!;
  if (isDesktop(testInfo)) expect(box.y + box.height).toBeLessThanOrEqual(header.y + 1);
  else expect(box.y).toBeGreaterThanOrEqual(header.y);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await fits(page);
  await shot(page, "chat-list", testInfo);

  await picture.click();
  const switcher = page.getByTestId("switcher");
  await expect(switcher.getByTestId(/^profile-/)).toHaveCount(3);
  await expect(switcher.getByTestId("switcher-add")).toBeVisible();
  await expect(switcher.getByTestId("switcher-settings")).toBeVisible();
  await shot(page, "chat-list-switcher", testInfo);

  const third = switcher.getByTestId(/^profile-/).nth(2);
  const name = (await third.locator(".ui-row-label").textContent()) ?? "";
  await third.click();
  await expectChatsOf(page, name, testInfo);
  await fits(page);
  await shot(page, "after-switch", testInfo);
  expect(errors).toEqual([]);
});

test("the narrow list has the picture alone, and it opens the switcher", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "A phone has no narrow list.");
  await page.addInitScript(() => localStorage.setItem("layout.chatListWidth", "84"));
  await open(page, 3);
  const picture = page.getByTestId("chat-list-profile");
  await expect(picture).toBeVisible();
  await expect(picture).toHaveAccessibleName(/^Emil Dahl: profiles and settings/);
  await expect(picture.locator(".list-profile-name")).toHaveCount(0);
  await fits(page);
  await shot(page, "narrow-list", testInfo);
  await picture.click();
  await expect(page.getByTestId("switcher").getByTestId(/^profile-/)).toHaveCount(3);
});

test("Switch profile on the settings home: only with more than one profile", async ({ page }, testInfo) => {
  await open(page, 1);
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("settings-profile")).toBeVisible();
  await expect(page.getByTestId("switch-profile")).toHaveCount(0);

  for (const count of [2, 3]) {
    await open(page, count);
    await toSettings(page, isDesktop(testInfo));
    const row = page.getByTestId("switch-profile");
    await expect(row).toBeVisible();
    // Right under the profile row.
    const profile = (await page.getByTestId("settings-profile").boundingBox())!;
    const box = (await row.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(profile.y + profile.height - 1);
    expect(box.y).toBeLessThan((await page.getByTestId("settings-invite").boundingBox())!.y);
    await expect(row.locator(".ui-row-label")).toHaveText(count === 2 ? /\S/ : "Switch profile");
    await fits(page);
    await shot(page, `settings-home-${count}`, testInfo);
  }

  await page.getByTestId("switch-profile").click();
  const switcher = page.getByTestId("switcher");
  await expect(switcher.getByTestId(/^profile-/)).toHaveCount(3);
  await expect(switcher.getByTestId("switcher-settings")).toHaveCount(0);
  await shot(page, "settings-switcher", testInfo);
  const second = switcher.getByTestId(/^profile-/).nth(1);
  const name = (await second.locator(".ui-row-label").textContent()) ?? "";
  await second.click();
  await expectChatsOf(page, name, testInfo);
});

test("Advanced still has Other profiles", async ({ page }, testInfo) => {
  await open(page, 2);
  await toSettings(page, isDesktop(testInfo));
  await openAdvanced(page);
  await expect(page.getByTestId("other-profiles")).toBeVisible();
  await page.getByTestId("other-profiles").click();
  await expect(page.getByTestId("switcher")).toBeVisible();
});
