// SPDX-License-Identifier: AGPL-3.0-only
// Welcome and Welcome back without "accounts" (#1002): the revised boards 1.1.1 and 1.1.2. Welcome back opens the key form
// while the key is the only way in, and is the chooser once there is another.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const address = (search = "") => `/tests/browser/onboarding/setup.html${search}`;
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1002/${name}-${project.name}.png`, animations: "disabled" });
/** On a phone the fake back end is one, so that the texts say "phone". */
const where = (testInfo: TestInfo, more = "") => `?${[isDesktop(testInfo) ? "" : "phone=ios", more].filter(Boolean).join("&")}`;

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Welcome: New user and I already have a profile", async ({ page }, testInfo) => {
  await page.goto(address(where(testInfo)));
  await expect(page.getByTestId("create-account")).toHaveText("I’m new here");
  await expect(page.getByTestId("sign-in")).toHaveText("I already have a profile");
  await expect(page.getByText("No phone number or email. Just you.")).toBeVisible();
  expect(await page.getByTestId("welcome").innerText()).not.toMatch(/account/i);
  await fits(page);
  await shot(page, "welcome", testInfo);
});

test("Welcome back opens the key form while the key is the only way in", async ({ page }, testInfo) => {
  await page.goto(address(where(testInfo)));
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("key")).toBeFocused();
  await expect(page.getByTestId("welcome-back")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
  expect(await page.getByTestId("sign-in-screen").innerText()).not.toMatch(/account/i);
  await fits(page);
  await shot(page, "welcome-back-key", testInfo);
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
});

test("Welcome back is the chooser once there is another way in", async ({ page }, testInfo) => {
  await page.goto(address(where(testInfo, "ways=link,guardians")));
  await page.getByTestId("sign-in").click();
  const chooser = page.getByTestId("welcome-back");
  await expect(chooser).toBeVisible();
  await expect(chooser.getByText(`Choose how to get your profile onto this ${isDesktop(testInfo) ? "computer" : "phone"}.`)).toBeVisible();
  await expect(chooser.locator("button.way-in")).toHaveCount(3);
  await expect(page.getByTestId("way-link")).toContainText("I have my other device here");
  await expect(page.getByTestId("way-guardians")).toContainText("Recover with guardians");
  await expect(page.getByTestId("way-key")).toContainText("Use my profile key");
  expect(await chooser.innerText()).not.toMatch(/account/i);
  for (const id of ["way-link", "way-guardians", "way-key"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await fits(page);
  await shot(page, "welcome-back-chooser", testInfo);

  await page.getByTestId("way-link").click();
  await expect(page.locator("body")).toHaveAttribute("data-opened", "link");
  await page.getByTestId("way-key").click();
  await expect(page.getByTestId("key")).toBeFocused();
  await page.getByTestId("onboarding-back").click();
  await expect(chooser).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
});
