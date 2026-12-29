// SPDX-License-Identifier: AGPL-3.0-only
// A computer and a phone have the same Welcome (whitenoise-ios/.../Onboarding/WelcomeView.swift). On a computer "I already have
// a profile" opens the code to link it (#413, UI spec U11, board 7.1.11), with "I am new here" and "Use my profile key" as the
// quiet ways.
// A computer is a desktop build at any window width, so both widths show both.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/413/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a computer opens with the people, and the code is behind I already have a profile", async ({ page }, testInfo) => {
  await page.goto("/?new");
  await expect(page.getByTestId("welcome").getByTestId("create-account")).toHaveText("I’m new here");
  await expect(page.getByTestId("link-code")).toHaveCount(0);
  await fits(page);
  await shot(page, "computer-people", testInfo);
  await page.getByTestId("sign-in").click();
  const welcome = page.getByTestId("link-welcome");
  await expect(welcome.getByTestId("link-code")).toBeVisible();
  await expect(welcome).toContainText("Scan this with your other device.");
  await expect(welcome.getByTestId("welcome-ways").getByRole("button")).toHaveText(["I am new here", "Use my profile key"]);
  await fits(page);
  await shot(page, "computer-welcome", testInfo);

  // "I am new here": the sign-up, whose way back is the Welcome; from there a new code is shown.
  await welcome.getByTestId("create-account").click();
  await expect(page.getByTestId("name")).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await page.getByTestId("welcome").getByTestId("sign-in").click();
  await expect(welcome.getByTestId("link-code")).toBeVisible();

  // "Use my profile key": the key form, whose way back is the code.
  await welcome.getByTestId("sign-in").click();
  await expect(page.getByTestId("sign-in-screen")).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(welcome.getByTestId("link-code")).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("welcome").getByTestId("create-account")).toBeVisible();
});

test("a code nobody scanned stops after ten minutes, and a new one comes when asked", async ({ page }, testInfo) => {
  await page.clock.install();
  await page.goto("/?new");
  await page.getByTestId("sign-in").click();
  const welcome = page.getByTestId("link-welcome");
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

test("a phone's Welcome is the same, and opens nothing on a relay", async ({ page }, testInfo) => {
  await page.goto("/?new&phone");
  const welcome = page.getByTestId("welcome");
  await expect(welcome.getByTestId("create-account")).toHaveText("I’m new here");
  await expect(welcome.getByTestId("sign-in")).toHaveText("I already have a profile");
  await expect(welcome.getByTestId("link-code")).toHaveCount(0);
  await fits(page);
  await shot(page, "phone-welcome", testInfo);
});

test("the people of the Welcome keep their heads in a low window", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 500 });
  await page.goto("/?new");
  await expect(page.getByTestId("create-account")).toBeVisible();
  const picture = page.locator(".welcome canvas, [data-testid=welcome] canvas").first();
  // The top rows of the picture hold only the ground and its marks, no paper.
  await expect
    .poll(() =>
      picture.evaluate((canvas: HTMLCanvasElement) => {
        const { data } = (canvas.getContext("2d") as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, 2);
        const all = (canvas.getContext("2d") as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height).data;
        const paper = (pixels: Uint8ClampedArray) => {
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if ((pixels[i + 3] ?? 0) > 200 && (pixels[i + 2] ?? 0) > 200) count++;
          }
          return count;
        };
        return [paper(all) > 0, paper(data)];
      }),
    )
    .toEqual([true, 0]);
});
