// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a location (#1008, board 1.5.4): on a phone Location is in the attach sheet, finds the position, and sends it after "Send
// this location"; a message that is a location is a card that opens maps. A computer has no Location, and shows the card.
// The whole app over the fake, at both widths, light and dark.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1008/${name}-${project.name}.png` });

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const sent = "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954";

test.use({
  timezoneId: "UTC",
  locale: "en-US",
  permissions: ["geolocation"],
  geolocation: { latitude: 52.520008, longitude: 13.404954, accuracy: 20 },
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  // What "Open in maps" opens, instead of a window.
  await page.addInitScript(() => {
    const opened: string[] = [];
    Object.assign(window, { opened });
    window.open = () => {
      const target = { opener: null, location: { href: "" } };
      queueMicrotask(() => opened.push(target.location.href));
      return target as unknown as Window;
    };
  });
});

async function openChat(page: Page, search: string) {
  await page.goto(`/${search}`);
  await expect(page.getByTestId("chats")).toBeVisible();
  await page.getByRole("button", { name: /^Book club/ }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText("Book club");
  await expect(page.getByTestId("composer-text")).toBeVisible();
}

const opened = (page: Page) => page.evaluate(() => (window as unknown as { opened: string[] }).opened);

test("on a phone Location is in the attach sheet; its sheet shows where the phone is and sends it as a card", async ({ page }, testInfo) => {
  // The fake as an iPhone, at either width: what a phone offers.
  await openChat(page, "?phone");
  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    await page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem", { name: "Location" }).click();
  } else {
    // The browser's screen is not touched: no camera nor photo library, so the drawer's one row has room for it.
    await expect(page.getByTestId("attach-sheet").locator(".attach-option")).toHaveText(["File", "Ask everyone something", "Location", "Contact"]);
    await shot(page, "drawer", testInfo);
    await page.getByTestId("attach-option-location").click();
  }

  const sheet = page.getByRole("dialog", { name: "Share location" });
  await expect(sheet.getByTestId("share-location-coordinates")).toHaveText("52.520008, 13.404954");
  await expect(sheet.getByTestId("share-location-send")).toBeEnabled();
  await shot(page, "sheet", testInfo);

  await sheet.getByTestId("share-location-send").click();
  await expect(sheet).toHaveCount(0);
  const card = page.getByTestId("conversation").getByTestId("location-card").last();
  await expect(card).toContainText("Location");
  await expect(card).toContainText("52.520008, 13.404954");
  await expect(card).toContainText("Open in maps");
  await expect(page.getByTestId("conversation").getByText(sent)).toHaveCount(0);
  await expect(page.getByTestId("conversation").getByTestId("link-preview")).toHaveCount(0);
  await shot(page, "card-phone", testInfo);

  // An iPhone opens Apple Maps.
  await card.click();
  await expect.poll(() => opened(page)).toEqual(["https://maps.apple.com/?ll=52.520008,13.404954&q=52.520008,13.404954"]);
});

test("where it is refused, the sheet says so and sends nothing", async ({ page, context }, testInfo) => {
  await context.clearPermissions();
  await openChat(page, "?phone=android");
  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    await page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem", { name: "Location" }).click();
  } else {
    await page.getByTestId("attach-option-location").click();
  }
  const sheet = page.getByRole("dialog", { name: "Share location" });
  await expect(sheet.getByTestId("share-location-status")).toHaveText("Location access is unavailable.");
  await expect(sheet.getByTestId("share-location-retry")).toBeVisible();
  await shot(page, "denied", testInfo);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("location-card")).toHaveCount(0);
});

test("a computer offers no Location, and a location sent to it is a card that opens Google Maps", async ({ page }, testInfo) => {
  await openChat(page, "");
  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    const menu = page.getByRole("menu", { name: "Add attachment" });
    await expect(menu.getByRole("menuitem").first()).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Location" })).toHaveCount(0);
  } else {
    const drawer = page.getByTestId("attach-sheet");
    await expect(drawer.locator(".attach-option").first()).toBeVisible();
    await expect(drawer.getByTestId("attach-option-location")).toHaveCount(0);
    await expect(drawer.getByTestId("attach-option-more")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");

  // As another app would send it: the link, typed.
  await page.getByTestId("composer-text").fill(sent);
  await page.getByTestId("composer-send").click();
  const card = page.getByTestId("conversation").getByTestId("location-card").last();
  await expect(card).toContainText("52.520008, 13.404954");
  await shot(page, "card-computer", testInfo);
  await card.click();
  await expect.poll(() => opened(page)).toEqual([sent]);
});
