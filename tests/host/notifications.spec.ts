// SPDX-License-Identifier: AGPL-3.0-only
// A phone's notifications in a world of the dev host: whether its owner lets the app notify is what the page's address
// says (`notifications=denied`, `granted`), and an owner who was never asked allows when the system asks.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

async function openNotifications(page: Page) {
  await toSettings(page);
  await page.getByTestId("settings-notifications").click();
  await expect(page.getByTestId("page-notifications")).toBeVisible();
  await expect(page.getByTestId("local-notifications")).toBeEnabled();
}

test("a phone that refused notifications says so, and offers the system's settings", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "", notifications: "denied" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  await expect(page.getByTestId("notification-permission")).toHaveAttribute("data-permission", "denied");
  await expect(page.getByTestId("open-notification-settings")).toBeVisible();
  await expect(page.getByTestId("allow-notifications")).toHaveCount(0);
});

test("a phone that allows notifications has them on for a new profile", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "android", notifications: "granted" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  await expect(page.getByTestId("notification-permission")).toHaveCount(0);
  await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "true");
});

test("a phone whose owner was never asked offers to allow, and its owner allows when the system asks", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openNotifications(page);
  // A new profile is not asked at sign-up: after its first message or invite (docs/notifications.md).
  await expect(page.getByTestId("notification-permission")).toHaveAttribute("data-permission", "notDetermined");
  await page.getByTestId("allow-notifications").click();
  await expect(page.getByTestId("notification-permission")).toHaveCount(0);
  await expect(page.getByTestId("local-notifications")).toHaveAttribute("aria-checked", "true");
  // The phone keeps its owner's answer, not the page.
  await page.reload();
  await openNotifications(page);
  await expect(page.getByTestId("notification-permission")).toHaveCount(0);
});
