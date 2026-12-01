// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "@playwright/test";

test("shell", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await expect(page.getByTestId("shell")).toBeVisible();
  const desktop = testInfo.project.name.startsWith("desktop");
  const dark = testInfo.project.name.endsWith("dark");

  // One column on a phone; rail, list and main pane on a desktop.
  await expect(page.getByTestId("list")).toBeVisible();
  for (const [name, visible] of [["rail", desktop], ["main", desktop], ["tabs", !desktop]] as const) {
    await expect(page.getByTestId(name)).toBeVisible({ visible });
  }
  const width = page.viewportSize()?.width ?? 0;
  const list = await page.getByTestId("list").boundingBox();
  expect(list?.width).toBe(desktop ? 300 : width);
  if (desktop) expect((await page.getByTestId("rail").boundingBox())?.width).toBe(68);

  // The colours follow the system.
  await expect(page.locator("body")).toHaveCSS("background-color", dark ? "rgb(18, 26, 21)" : "rgb(253, 253, 251)");

  // Nothing sticks out sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

  await page.screenshot({ path: `evidence/200/shell-${testInfo.project.name}.png` });

  // The fake back end answers.
  await page.getByTestId(desktop ? "rail-settings" : "open-settings").click();
  await expect(page.getByTestId("version")).toHaveText("Version 0.1.0, MDK 0.19.0");
  expect(errors).toEqual([]);
});

test("the layout changes at 900 px", async ({ page }) => {
  await page.setViewportSize({ width: 899, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("tabs")).toBeVisible();
  await expect(page.getByTestId("rail")).toBeHidden();
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.getByTestId("rail")).toBeVisible();
  await expect(page.getByTestId("tabs")).toBeHidden();
});
