// SPDX-License-Identifier: AGPL-3.0-only
// Typing in an open conversation (#952): the composer follows each key, and the timeline stays where it is while the draft is
// saved. That the rows are not drawn again is counted in src/features/conversation/typing.test.tsx.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/952/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC" });

test("typing shows in the composer, and the timeline stays as it was", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  const scroller = page.getByTestId("timeline-scroller");
  await expect(page.getByTestId("timeline-row").first()).toBeVisible();
  const field = page.getByTestId("composer-text");
  await expect(field).toBeEditable();
  const before = await scroller.evaluate((element) => element.scrollTop);

  await field.pressSequentially("See you all on Thursday", { delay: 15 });
  await expect(field).toHaveValue("See you all on Thursday");
  // The draft is saved after a pause, and MDK sends the window again with it.
  await page.waitForTimeout(600);
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(before);
  await shot(page, "typing", testInfo);
});
