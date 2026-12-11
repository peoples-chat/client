// SPDX-License-Identifier: AGPL-3.0-only
// #422, UI spec U34 (boards 7.3.7 and 7.3.6): after a sign-in with the key on a device whose profile has another device, a
// screen says where the chats are, in place of the chats; "Link this phone" opens Link this device (a join by code, #484),
// "I no longer have that device" goes on to the chats; afterwards the chat list's card "Bring your chats over" leads back.
// At both widths, light and dark (the projects of playwright.config.ts).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/422/${name}-${project.name}.png`, animations: "disabled" });

/** The app of a device that signed in with the key, as tests/browser/devices/devices.tsx seeds it; a phone at its width. */
const app = (testInfo: TestInfo, search: string) =>
  `/tests/browser/devices/index.html?${search}${isDesktop(testInfo) ? "" : "&phone"}`;

const calls = (page: Page, name: Parameters<Window["fake"]["calls"]>[0]) =>
  page.evaluate((command) => window.fake.calls(command), name);

test.use({ timezoneId: "UTC", locale: "en-US", reducedMotion: "reduce" });

/** Nothing sticks out of the screen, and every button's text is whole. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() => [...document.querySelectorAll("button")].every((button) => button.scrollWidth <= button.clientWidth)),
  ).toBe(true);
}

test("after the setup, the screen takes the chats' place and Link this phone opens Link this device", async ({ page }, testInfo) => {
  await page.goto(app(testInfo, "signins&setup"));
  await page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 600_000, approveAfter: 600_000, scanNewDeviceAfter: null }));
  const screen = page.getByTestId("join-offer");
  await expect(screen.getByRole("heading", { level: 1 })).toHaveText("Your chats are on your other device");
  await expect(screen).toContainText("You signed in with your profile key.");
  await expect(screen).toContainText("Your other device approves the link, and your chats come over.");
  const link = screen.getByTestId("join-offer-link");
  await expect(link).toHaveText(isDesktop(testInfo) ? "Link this computer" : "Link this phone");
  await expect(screen.getByTestId("join-offer-no-device")).toHaveText("I no longer have that device");
  // A screen, not a dialog over the chats.
  await expect(page.getByTestId("chats")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(link).toBeInViewport();
  await fits(page);
  await shot(page, "1-screen", testInfo);

  await link.click();
  const sheet = page.getByTestId("join-link-sheet");
  await expect(sheet.getByTestId("link-code")).toBeVisible();
  await expect(screen).toHaveCount(0);
  expect(await calls(page, "showJoinCode")).toHaveLength(1);
  expect(await calls(page, "startDeviceLink")).toEqual([]);
  await shot(page, "2-link-this-device", testInfo);
});

test("I no longer have that device goes on to the chats, where the card brings them over", async ({ page }, testInfo) => {
  await page.goto(app(testInfo, "signins&setup"));
  await page.evaluate(() => Object.assign(window.linkTiming, { scanAfter: 600_000, approveAfter: 600_000, scanNewDeviceAfter: null }));
  await page.getByTestId("join-offer-no-device").click();
  await expect(page.getByTestId("chats")).toBeVisible();
  await expect(page.getByTestId("join-offer")).toHaveCount(0);
  await expect(page.getByTestId("join-link-sheet")).toHaveCount(0);
  expect(await calls(page, "startFresh")).toEqual([]);
  expect(await calls(page, "showJoinCode")).toEqual([]);

  const card = page.getByTestId("bring-chats-card");
  await expect(card).toContainText("Bring your chats over");
  await expect(card).toContainText("Link this device to your other device to bring your chats here.");
  await expect(card.getByTestId("bring-chats-link")).toHaveText("Link this device");
  await expect(card.getByTestId("bring-chats-dismiss")).toHaveText("Not now");
  await fits(page);
  await shot(page, "3-chats-card", testInfo);

  await card.getByTestId("bring-chats-link").click();
  await expect(page.getByTestId("join-link-sheet").getByTestId("link-code")).toBeVisible();
});

test("at a later start there is no screen, only the card; Not now puts it away", async ({ page }, testInfo) => {
  await page.goto(app(testInfo, "signins"));
  await expect(page.getByTestId("chats")).toBeVisible();
  // MDK says each part when the account goes online (docs/devices.md); the fake does not by itself.
  await page.evaluate(() => window.fake.emit("devicesChanged", { accountIdHex: window.account, part: "signIns" }));
  const card = page.getByTestId("bring-chats-card");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("join-offer")).toHaveCount(0);
  await card.getByTestId("bring-chats-dismiss").click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("chats")).toBeVisible();
});
