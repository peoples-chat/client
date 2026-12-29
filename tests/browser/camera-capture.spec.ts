// SPDX-License-Identifier: AGPL-3.0-only
// The file fields Android's CameraChromeClient reads (#1094): "Take photo" and the chat's camera ask for the camera with
// `capture` and photos in `accept`; "Choose a photo" has no `capture`, and gets the picker. On the fake, at both widths.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";
import { toSettings } from "./shell/toSettings";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({
    path: `evidence/1094/${name}-${project.name}.png`,
    animations: "disabled",
  });
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

test.use({ timezoneId: "UTC", locale: "en-US" });

async function phoneWebView(page: Page, testInfo: TestInfo) {
  if (isDesktop(testInfo)) return;
  // A phone's web view: a coarse pointer, as `hasCamera` asks.
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      match(query.includes("pointer: coarse") ? "all" : query);
  });
}

test("the profile photo: Take photo asks for the camera, Choose a photo for the picker", async ({
  page,
}, testInfo) => {
  const phone = !isDesktop(testInfo);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await phoneWebView(page, testInfo);
  await page.goto("/tests/browser/profile/index.html?pictures");
  await toSettings(page, !(phone));
  await page.getByTestId("settings-profile").click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
  await page.getByTestId("photo").click();
  const rows = ["Choose a photo", "Remove photo"];
  await expect(page.getByRole("menuitem")).toHaveText(
    phone ? ["Take photo", ...rows] : rows,
  );
  await shot(page, "profile-photo-menu", testInfo);

  await page
    .getByRole("menuitem", { name: phone ? "Take photo" : "Choose a photo" })
    .click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("confirm").click();
  const field = (await chooser).element();
  // What CameraCapture.kind reads: capture on, photos accepted, so the camera takes a photo.
  expect(await field.getAttribute("accept")).toBe("image/*");
  expect(await field.getAttribute("capture")).toBe(phone ? "user" : null);
  // Choose a photo never asks for the camera.
  await expect(page.getByTestId("photo-file")).not.toHaveAttribute("capture");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("the chat's camera asks for the camera, for a photo", async ({
    page,
  }, testInfo) => {
    test.skip(isDesktop(testInfo), "a phone's composer");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
    await page.goto("/");
    await page.getByRole("button", { name: /^Ana/ }).first().click();
    await expect(page.getByTestId("chat-title")).toHaveText("Ana");
    await expect(page.getByTestId("composer-camera")).toBeVisible();
    await shot(page, "chat-camera", testInfo);
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("composer-camera").click();
    const field = (await chooser).element();
    expect(await field.getAttribute("capture")).toBe("environment");
    // Photos and videos: a photo, as the camera opens on iPhone (CameraCaptureTest.chatCamera).
    expect(await field.getAttribute("accept")).toBe("image/*,video/*");
  });
});
