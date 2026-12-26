// SPDX-License-Identifier: AGPL-3.0-only
// A computer's first screen is the code to link it (#413, UI spec U11, board 7.1.11), with "I am new here" and "Use my
// profile key" as the quiet ways; a phone keeps White Noise's Welcome (whitenoise-ios/.../Onboarding/WelcomeView.swift).
// A computer is a desktop build at any window width, so both widths show both.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/413/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a computer opens with the code, and the quiet ways end its session", async ({ page }, testInfo) => {
  await page.goto("/?new");
  const welcome = page.getByTestId("welcome");
  await expect(welcome.getByTestId("link-code")).toBeVisible();
  await expect(welcome).toContainText("Scan this with your other device.");
  await expect(welcome.getByTestId("welcome-ways").getByRole("button")).toHaveText(["I am new here", "Use my profile key"]);
  await fits(page);
  await shot(page, "computer-welcome", testInfo);

  // "I am new here": the sign-up; back on the Welcome a new code is shown.
  await welcome.getByTestId("create-account").click();
  await expect(page.getByTestId("name")).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("welcome").getByTestId("link-code")).toBeVisible();

  // "Use my profile key": the key form, whose way back is the Welcome.
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("sign-in-screen")).toBeVisible();
});

test("a code nobody scanned stops after ten minutes, and a new one comes when asked", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto("/?new");
  const welcome = page.getByTestId("welcome");
  await expect(welcome.getByTestId("link-code")).toBeVisible();
  await page.clock.fastForward("10:00");
  const stopped = welcome.getByTestId("link-stopped");
  await expect(stopped).toContainText("This code has stopped.Nobody scanned it for ten minutes.");
  await expect(welcome.getByTestId("link-code")).toHaveCount(0);
  await expect(stopped.getByTestId("link-show-new")).toHaveText("Show a new code");
  await expect(stopped.getByTestId("welcome-ways").getByRole("button")).toHaveText(["I am new here", "Use my profile key"]);
  await fits(page);
  await shot(page, "computer-welcome-stopped", testInfo);
  await stopped.getByTestId("link-show-new").click();
  await expect(welcome.getByTestId("link-code")).toBeVisible();
});

test("a phone keeps its Welcome, which opens nothing on a relay", async ({ page }, testInfo) => {
  await page.goto("/?new&phone");
  const welcome = page.getByTestId("welcome");
  await expect(welcome.getByTestId("create-account")).toHaveText("I’m new here");
  await expect(welcome.getByTestId("sign-in")).toHaveText("I already have a profile");
  await expect(welcome.getByTestId("link-code")).toHaveCount(0);
  await fits(page);
  await shot(page, "phone-welcome", testInfo);
});
