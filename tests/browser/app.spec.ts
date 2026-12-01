// SPDX-License-Identifier: AGPL-3.0-only
// The app as main.tsx starts it, on the fake.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/905/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test("from the welcome to the chats, and back by signing out", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const desktop = isDesktop(testInfo);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?new");
  await expect(page.getByTestId("create-account")).toBeVisible();
  await expect(page.getByTestId("sign-in")).toBeVisible();
  await fits(page);
  await shot(page, "welcome", testInfo);

  await page.getByTestId("create-account").click();
  await expect(page.getByTestId("name")).toHaveValue("Quiet Heron");
  await page.getByTestId("name").fill("Nora Vind");
  await page.getByTestId("continue").click();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByText("No chats yet")).toHaveCount(1);
  await fits(page);
  await shot(page, "chats-new-profile", testInfo);

  await page.getByTestId(desktop ? "rail-settings" : "open-settings").click();
  await expect(page.getByTestId("settings-home").getByText("Nora Vind")).toBeVisible();
  await page.getByTestId("settings-account").click();
  await shot(page, "account", testInfo);
  await page.getByTestId("sign-out").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  await fits(page);
  expect(errors).toEqual([]);
});

test("goes straight to the chats with an account", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByText("Weekend trip")).toBeVisible();
  await expect(page.getByTestId("welcome")).toHaveCount(0);
  await shot(page, "chats", testInfo);
});
