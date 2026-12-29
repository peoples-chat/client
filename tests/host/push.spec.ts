// SPDX-License-Identifier: AGPL-3.0-only
// A phone's build with push in a world of the dev host (`pushBuild` in the page's address): the core registers with the
// token the phone's system gives, and says what the address says the phone lacks. The fake's own tests of these screens
// are tests/browser/push-settings.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

async function openNotifications(page: Page) {
  await toSettings(page);
  await page.getByTestId("settings-notifications").click();
  await expect(page.getByTestId("page-notifications")).toBeVisible();
  await expect(page.getByTestId("local-notifications")).toBeEnabled();
}

test("an iPhone's build without push offers none", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "", notifications: "granted" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("native-push")).toHaveCount(0);
});

test("an iPhone's build with push turns Native Push on, and it stays on", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "", notifications: "granted", pushBuild: "" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  const toggle = page.getByTestId("native-push");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("native-push-incomplete")).toHaveCount(0);
  // The core keeps the choice, not the page.
  await page.reload();
  await openNotifications(page);
  await expect(page.getByTestId("native-push")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("native-push-incomplete")).toHaveCount(0);
});

test("an iPhone that gets no token says the setup is incomplete", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "", notifications: "granted", pushBuild: "no-token" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  await page.getByTestId("native-push").click();
  await expect(page.getByTestId("native-push")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("native-push-incomplete")).toBeVisible();
  await expect(page.getByTestId("native-push-try-again")).toBeVisible();
});

test("an iPhone whose owner refused notifications gets no push, and is told why", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "", notifications: "denied", pushBuild: "" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  await page.getByTestId("native-push").click();
  await expect(page.getByTestId("push-error-nativePush")).toBeVisible();
  await expect(page.getByTestId("native-push")).toHaveAttribute("aria-checked", "false");
});

for (const lacks of ["no-play", "no-firebase"]) {
  test(`an Android phone's build with push and ${lacks} cannot choose push`, async ({ page, makeWorld }) => {
    const world = await makeWorld({ phone: "android", notifications: "granted", pushBuild: lacks });
    await page.goto(`/${world.search}`);
    await signUp(page, "Mia");
    await openNotifications(page);
    await expect(page.getByTestId("notification-delivery")).toHaveAttribute("data-mode", "local");
    await expect(page.getByTestId("delivery-push-unusable")).toBeVisible();
    await expect(page.getByTestId("delivery-push")).toHaveCount(0);
  });
}
