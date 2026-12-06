// SPDX-License-Identifier: AGPL-3.0-only
// This radio (#1071): the page behind the radio card's chevron on boards 1.8.5 and 2.1.7, at both widths, light and dark,
// over the fake back end's radio.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1071/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** Radio, with the radio paired over `link`: Bluetooth by the fake radio's name, USB by its port. */
async function pairedRadio(page: Page, testInfo: TestInfo, link: "bluetooth" | "usb", query = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1${query}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-radio").click();
  await page.getByTestId("radio-pair").click();
  const ports = page.getByTestId(link === "bluetooth" ? "radio-ports-bluetooth" : "radio-ports-usb");
  await ports.getByTestId("radio-port").first().getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the radio card's chevron opens This radio: model, firmware, battery, link and the hour's airtime", async ({
  page,
}, testInfo) => {
  await pairedRadio(page, testInfo, "bluetooth", "&airtime=12400");
  const open = page.getByTestId("radio-card-open");
  await expect(open.locator(".radio-card-chevron")).toBeVisible();
  await fits(page);
  await shot(page, "radio-card", testInfo);

  await open.click();
  await expect(page.getByTestId("this-radio")).toBeVisible();
  await expect(page.getByTestId("this-radio-model")).toHaveText("Seeed Tracker T1000-E");
  await expect(page.getByTestId("this-radio-firmware")).toHaveText("v1.18.0");
  await expect(page.getByTestId("this-radio-battery")).toHaveText("92% (3.86 V)");
  await expect(page.getByTestId("this-radio-link")).toHaveText("Bluetooth");
  await expect(page.getByTestId("this-radio-airtime-used")).toHaveText("12.4 s of 36 s");
  await expect(page.getByTestId("this-radio-airtime-frees")).toContainText("At ");
  await expect(page.getByTestId("radio-forget")).toBeVisible();
  await fits(page);
  await shot(page, "this-radio-bluetooth", testInfo);

  // Read-only: Forget is the one control, and it asks first.
  await page.getByTestId("radio-forget").click();
  await expect(page.getByTestId("radio-forget-dialog")).toBeVisible();
  await shot(page, "this-radio-forget", testInfo);
  await page.getByTestId("radio-forget-dialog").getByTestId("confirm").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-name")).toHaveText("No radio paired");
});

test("over USB: the cable and its port, and no battery reading", async ({ page }, testInfo) => {
  await pairedRadio(page, testInfo, "usb");
  await page.getByTestId("radio-card-open").click();
  await expect(page.getByTestId("this-radio-port")).toHaveText("/dev/cu.usbmodem1101");
  await expect(page.getByTestId("this-radio-link")).toHaveText("USB cable");
  await expect(page.getByTestId("this-radio-battery")).toHaveText("Not read over USB");
  await expect(page.getByTestId("this-radio-airtime-frees")).toHaveCount(0);
  await fits(page);
  await shot(page, "this-radio-usb", testInfo);
});

test("with the hour's airtime used up", async ({ page }, testInfo) => {
  await pairedRadio(page, testInfo, "bluetooth", "&airtime=35500");
  await page.getByTestId("radio-card-open").click();
  await expect(page.getByTestId("this-radio-airtime-used")).toHaveText("35.5 s of 36 s");
  await expect(page.getByTestId("this-radio-airtime").locator(".radio-airtime-full")).toBeVisible();
  await fits(page);
  await shot(page, "this-radio-airtime-full", testInfo);
});
