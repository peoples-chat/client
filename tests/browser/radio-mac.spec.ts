// SPDX-License-Identifier: AGPL-3.0-only
// A radio over Bluetooth on a Mac (#1045): Pair a radio's Nearby radios beside the USB ports (board 1.8.6, with d-radio's
// desktop settings 2.1.7), the radio card's "Connected by Bluetooth" (1.8.5), and USB still pairing; on Windows and
// Linux, USB alone and the Radio settings saying so. Light and dark, at desktop width and at phone width (a narrow
// window), over the fake back end's computer.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1045/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openRadio(page: Page, testInfo: TestInfo, query = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1${query}`);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-radio").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.describe("on a Mac", () => {
  test("Nearby radios beside the USB ports, then Connected by Bluetooth", async ({ page }, testInfo) => {
    await openRadio(page, testInfo, "&computer=macos");
    await expect(page.getByTestId("radio-usb-only")).toHaveCount(0);
    await page.getByTestId("radio-pair").click();
    const nearby = page.getByTestId("radio-ports-bluetooth").getByTestId("radio-port");
    await expect(nearby).toHaveCount(2);
    await expect(nearby.nth(0)).toContainText("MeshCore-4F2A");
    await expect(nearby.nth(0)).toContainText("MeshCore, Bluetooth, strong signal");
    await expect(page.getByTestId("radio-ports-bluetooth")).toContainText("Nearby");
    await expect(page.getByTestId("radio-ports-usb").getByTestId("radio-port")).toHaveCount(2);
    await expect(page.getByTestId("radio-ports-usb")).toContainText("USB ports");
    await expect(page.getByTestId("radio-pair-page")).toContainText("keep it close to the Mac, or plug it in with a USB cable");
    await expect(page.getByTestId("radio-pair-pin")).toHaveText("Your Mac then asks for the radio’s PIN. A radio with a screen shows it.");
    await fits(page);
    await shot(page, "nearby-and-usb", testInfo);

    await nearby.nth(0).getByTestId("radio-pair-port").click();
    await expect(page.getByTestId("radio-settings")).toBeVisible();
    await expect(page.getByTestId("radio-name")).toHaveText("MeshCore-4F2A");
    await expect(page.getByTestId("radio-connection")).toHaveText("Connected by Bluetooth");
    await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
    await fits(page);
    await shot(page, "connected-bluetooth", testInfo);
  });

  test("USB still pairs", async ({ page }, testInfo) => {
    await openRadio(page, testInfo, "&computer=macos");
    await page.getByTestId("radio-pair").click();
    await page.getByTestId("radio-ports-usb").getByTestId("radio-port").filter({ hasText: "T1000-E" }).getByTestId("radio-pair-port").click();
    await expect(page.getByTestId("radio-settings")).toBeVisible();
    await expect(page.getByTestId("radio-connection")).toHaveText("Connected by USB");
    await fits(page);
    await shot(page, "connected-usb", testInfo);
  });

  test("nothing nearby and nothing plugged in", async ({ page }, testInfo) => {
    await openRadio(page, testInfo, "&computer=macos&radio=none");
    await page.getByTestId("radio-pair").click();
    await expect(page.getByTestId("radio-ports-bluetooth").getByTestId("radio-no-ports")).toContainText("No radio nearby");
    await expect(page.getByTestId("radio-ports-usb").getByTestId("radio-no-ports")).toContainText("Nothing plugged in");
    await expect(page.getByTestId("radio-pair-pin")).toHaveCount(0);
    await fits(page);
    await shot(page, "none", testInfo);
  });
});

test("on Linux: USB alone, and the Radio settings say so", async ({ page }, testInfo) => {
  await openRadio(page, testInfo, "&computer=linux");
  const said = "On Windows and Linux, radios pair with a USB cable for now. Bluetooth works on phones and Macs.";
  await expect(page.getByTestId("radio-usb-only")).toHaveText(said);
  await fits(page);
  await shot(page, "linux-settings", testInfo);
  await page.getByTestId("radio-pair").click();
  await expect(page.getByTestId("radio-port")).toHaveCount(2);
  await expect(page.getByTestId("radio-ports-bluetooth")).toHaveCount(0);
  await expect(page.getByTestId("radio-usb-only")).toHaveText(said);
  await fits(page);
  await shot(page, "linux-pair", testInfo);
});
