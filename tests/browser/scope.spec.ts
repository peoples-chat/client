// SPDX-License-Identifier: AGPL-3.0-only
// The app as main.tsx starts it in a plain browser: an Add Profile dismissed half way leaves the shown account's chats live.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { exampleNsec } from "../../src/features/onboarding/setup/fakeSource";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/949/${name}-${project.name}.png` });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a dismissed Add Profile leaves the shown account's chats live", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByTestId("chats")).toBeVisible();

  await toSettings(page, isDesktop(testInfo));
  // The fake has two profiles: Add Profile is in the switcher, from Advanced's "Other profiles" (U13).
  await openAdvanced(page);
  await page.getByTestId("other-profiles").click();
  await page.getByTestId("switcher-add").click();
  const sheet = page.getByTestId("add-profile-sheet");
  await sheet.getByTestId("sign-in").click();
  // Half way: the checks are held, or with nothing to ask the chats would open without a press (#433).
  await page.evaluate(() => (window as unknown as { fake: { hold(command: string): unknown } }).fake.hold("advanceOnboarding"));
  await page.getByTestId("key").fill(exampleNsec);
  await page.getByTestId("submit-key").click();
  await expect(page.getByTestId("account-setup")).toBeVisible();
  await shot(page, "setup-before-dismiss", testInfo);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  if (isDesktop(testInfo)) await page.getByTestId("rail-chats").click();
  else while (!(await page.getByTestId("chats").isVisible())) await page.getByTestId("back").last().click();
  await page.getByText("See you at eight").click();
  const conversation = page.getByTestId("conversation");
  await expect(conversation.getByText("See you at eight")).toBeVisible();
  await expect(conversation.getByRole("alert")).toHaveCount(0);
  await shot(page, "chat-after-dismiss", testInfo);
  expect(errors).toEqual([]);
});
