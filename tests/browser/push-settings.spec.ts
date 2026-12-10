// SPDX-License-Identifier: AGPL-3.0-only
// The notification settings in a build with push (#1089), at both widths, light and dark: Native Push on an iPhone with its
// setup and developer rows, Delivery on Android with and without Google Play services, and a build without push.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1089/${name}-${project.name}.png`, animations: "disabled", fullPage: true });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

/** Nothing sticks out of the screen, or of the settings pane. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() => [...document.querySelectorAll(".settings-pane")].every((box) => box.scrollWidth <= box.clientWidth)),
  ).toBe(true);
}

async function openNotifications(page: Page, testInfo: TestInfo, search: string) {
  await page.goto(`/tests/browser/system-settings/index.html?${search}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-more").click();
  await page.getByTestId("settings-notifications").click();
  await expect(page.getByTestId("page-notifications")).toBeVisible();
  await expect(page.getByTestId("local-notifications")).toBeEnabled();
}

test("a build without push offers none, on an iPhone and on Android", async ({ page }, testInfo) => {
  await openNotifications(page, testInfo, "phone&notifications=granted");
  await expect.poll(() => calls(page, "pushStatus")).not.toHaveLength(0);
  await expect(page.getByTestId("native-push")).toHaveCount(0);
  await shot(page, "no-push-iphone", testInfo);

  await openNotifications(page, testInfo, "phone=android&notifications=granted");
  await expect(page.getByTestId("keep-connected")).toBeVisible();
  await expect(page.getByTestId("notification-delivery")).toHaveCount(0);
  await shot(page, "no-push-android", testInfo);
});

test("iPhone: Native Push off, on, and its setup", async ({ page }, testInfo) => {
  await openNotifications(page, testInfo, "phone&notifications=granted&pushBuild");
  const toggle = page.getByTestId("native-push");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Helps notifications arrive when peoples.chat is closed.")).toBeVisible();
  await fits(page);
  await shot(page, "iphone-native-push-off", testInfo);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("native-push-incomplete")).toHaveCount(0);
  await shot(page, "iphone-native-push-on", testInfo);

  // No token comes: setup is incomplete, and Try Again asks for one.
  await openNotifications(page, testInfo, "phone&notifications=granted&pushBuild=no-token");
  await page.getByTestId("native-push").click();
  const incomplete = page.getByTestId("native-push-incomplete");
  await expect(incomplete).toContainText("Native push setup is incomplete.");
  await expect(incomplete.getByTestId("native-push-try-again")).toHaveText("Try again");
  await fits(page);
  await shot(page, "iphone-native-push-incomplete", testInfo);
  await page.getByTestId("native-push-try-again").click();
  await expect.poll(() => calls(page, "requestPushToken")).toHaveLength(1);

  // The system refuses notifications: said under the switch.
  await openNotifications(page, testInfo, "phone&notifications=denied&pushBuild");
  await page.getByTestId("native-push").click();
  await expect(page.getByTestId("push-error-nativePush")).toHaveText("Notifications are disabled in system settings.");
  await expect(page.getByTestId("native-push")).toHaveAttribute("aria-checked", "false");
  await fits(page);
  await shot(page, "iphone-native-push-refused", testInfo);
});

test("iPhone: the developer rows", async ({ page }, testInfo) => {
  await openNotifications(page, testInfo, "phone&notifications=granted&pushBuild&developer");
  const rows = page.getByTestId("push-developer");
  await expect(page.getByTestId("push-token-state")).toContainText("Not received");
  await expect(page.getByTestId("push-server-state")).toContainText("Configured");
  await page.getByTestId("push-request-token").click();
  await expect(page.getByTestId("push-token-state")).toContainText("Received");
  await page.getByTestId("native-push").click();
  await expect(page.getByTestId("push-token-fingerprint")).toContainText("apns:");
  await expect(rows.getByTestId("push-refresh-token")).toBeVisible();
  await expect(rows.getByTestId("push-sync-registration")).toBeEnabled();
  await rows.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "iphone-developer-rows", testInfo);
});

test("Android: Delivery, Local and Push, and Push hidden without Google Play services", async ({ page }, testInfo) => {
  await openNotifications(page, testInfo, "phone=android&notifications=granted&pushBuild&profiles");
  const delivery = page.getByTestId("notification-delivery");
  await expect(delivery).toHaveAttribute("data-mode", "local");
  await expect(page.getByTestId("keep-connected")).toHaveCount(0);
  await expect(page.getByTestId("delivery-push")).toContainText("Push notifications");
  await expect(page.getByTestId("delivery-local")).toContainText("Local notifications");
  await fits(page);
  await shot(page, "android-delivery-local", testInfo);

  await page.getByTestId("delivery-push").click();
  await expect(delivery).toHaveAttribute("data-mode", "fcm");
  // Both profiles got push before the connection stopped.
  expect((await calls(page, "setNativePushEnabled")).map(([, enabled]) => enabled)).toEqual([true, true]);
  expect(await calls(page, "setBackgroundConnectionEnabled")).toHaveLength(1);
  await shot(page, "android-delivery-push", testInfo);

  await page.getByTestId("delivery-local").click();
  await expect(delivery).toHaveAttribute("data-mode", "local");

  await openNotifications(page, testInfo, "phone=android&notifications=granted&pushBuild=no-play");
  await expect(page.getByTestId("delivery-push")).toHaveCount(0);
  await expect(page.getByTestId("delivery-push-unusable")).toHaveText("Requires compatible Google Play services.");
  await fits(page);
  await shot(page, "android-delivery-no-play-services", testInfo);

  await openNotifications(page, testInfo, "phone=android&notifications=granted&pushBuild=no-firebase");
  await expect(page.getByTestId("delivery-push-unusable")).toHaveText(
    "Unavailable: Firebase isn’t configured or failed to start.",
  );
  await shot(page, "android-delivery-no-firebase", testInfo);
});

test("Android: Delivery waits for the permission", async ({ page }, testInfo) => {
  await openNotifications(page, testInfo, "phone=android&notifications=denied&pushBuild");
  await expect(page.getByTestId("notification-delivery")).toHaveAttribute("data-mode", "local");
  await expect(page.getByTestId("delivery-push")).toBeDisabled();
  await expect(page.getByTestId("delivery-local")).toBeDisabled();
  await fits(page);
  await shot(page, "android-delivery-permission-refused", testInfo);
});
