// SPDX-License-Identifier: AGPL-3.0-only
// A radio by USB cable on an Android phone (#1072): Pair a radio's "Connect with a USB cable instead" (board 1.8.6), the
// phone's USB port in place of Nearby, and the radio card's "Connected by USB" (1.8.5); on an iPhone, the line that says
// a cable isn't possible there. Light and dark, at phone width, and at desktop width as on a tablet.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function shot(page: Page, name: string, { project }: TestInfo) {
  // The pointer that tapped a row stays where the next row now is: off the page, so that nothing shows hovered.
  await page.mouse.move(0, (page.viewportSize()?.height ?? 1) - 1);
  await page.screenshot({ path: `evidence/1072/${name}-${project.name}.png`, animations: "disabled" });
}

async function openPairing(page: Page, testInfo: TestInfo, system: "android" | "ios") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1&phone=${system}`);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-radio").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await page.getByTestId("radio-pair").click();
  await expect(page.getByTestId("radio-pair-page")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("on an Android phone: Nearby, then the USB cable instead, then Connected by USB", async ({ page }, testInfo) => {
  await openPairing(page, testInfo, "android");
  await expect(page.getByTestId("radio-port")).toHaveCount(2);
  const instead = page.getByTestId("radio-cable-instead");
  await expect(instead).toHaveText("Connect with a USB cable instead");
  await fits(page);
  await shot(page, "nearby-cable-row", testInfo);

  await instead.click();
  const port = page.getByTestId("radio-port");
  await expect(port).toHaveCount(1);
  await expect(port).toContainText("T1000-E");
  await expect(port).toContainText("USB cable");
  await expect(page.getByTestId("radio-ports-usb")).toContainText("USB port");
  await expect(page.getByTestId("radio-ports-bluetooth")).toHaveCount(0);
  await expect(page.getByTestId("radio-pair-usb-dialog")).toBeVisible();
  await expect(page.getByTestId("radio-nearby-instead")).toHaveText("Look for radios nearby instead");
  await fits(page);
  await shot(page, "usb-port", testInfo);

  await port.getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-name")).toHaveText("MeshCore-4F2A");
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by USB");
  await fits(page);
  await shot(page, "connected-usb", testInfo);
});

test("on an iPhone: Nearby, and the line that a cable isn't possible", async ({ page }, testInfo) => {
  await openPairing(page, testInfo, "ios");
  await expect(page.getByTestId("radio-port")).toHaveCount(2);
  await expect(page.getByTestId("radio-no-cable-iphone")).toHaveText(
    "An iPhone can’t connect to a radio by USB cable. Pair it over Bluetooth.",
  );
  await expect(page.getByTestId("radio-cable-instead")).toHaveCount(0);
  await fits(page);
  await shot(page, "iphone-no-cable", testInfo);
});
