// SPDX-License-Identifier: AGPL-3.0-only
// A radio over Bluetooth on a phone: Pair a radio's Nearby radios (board 1.8.6) and the radio card's "Connected by
// Bluetooth" (1.8.5), light and dark, over the fake back end's Android phone (#1043) and iPhone (#1044); at phone width,
// and at desktop width as on a tablet.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const phones = [
  { system: "android", issue: 1043 },
  { system: "ios", issue: 1044 },
] as const;

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

for (const { system, issue } of phones) {
  const shot = (page: Page, name: string, { project }: TestInfo) =>
    page.screenshot({ path: `evidence/${issue}/${name}-${project.name}.png`, animations: "disabled" });

  async function openRadio(page: Page, testInfo: TestInfo, query = "") {
    await page.goto(`/tests/browser/settings/index.html?accounts=1&phone=${system}${query}`);
    await toSettings(page, isDesktop(testInfo));
    await page.getByTestId("settings-radio").click();
    await expect(page.getByTestId("radio-settings")).toBeVisible();
  }

  test.describe(`on ${system === "ios" ? "an iPhone" : "an Android phone"}`, () => {
    test("Nearby radios, with their signal, then Connected by Bluetooth", async ({ page }, testInfo) => {
      await openRadio(page, testInfo);
      await page.getByTestId("radio-pair").click();
      await expect(page.getByTestId("radio-pair-page")).toBeVisible();
      const radios = page.getByTestId("radio-port");
      await expect(radios).toHaveCount(2);
      await expect(radios.nth(0)).toContainText("MeshCore-4F2A");
      await expect(radios.nth(0)).toContainText("MeshCore, Bluetooth, strong signal");
      await expect(radios.nth(1)).toContainText("MeshCore-91C7");
      await expect(page.getByTestId("radio-pair-page")).toContainText("Nearby");
      await expect(page.getByTestId("radio-pair-pin")).toBeVisible();
      await fits(page);
      await shot(page, "nearby", testInfo);

      await radios.nth(0).getByTestId("radio-pair-port").click();
      await expect(page.getByTestId("radio-settings")).toBeVisible();
      await expect(page.getByTestId("radio-name")).toHaveText("MeshCore-4F2A");
      await expect(page.getByTestId("radio-connection")).toHaveText("Connected by Bluetooth");
      await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
      await expect(page.getByTestId("radio-heard-row")).toHaveCount(2);
      await fits(page);
      await shot(page, "connected", testInfo);
    });

    test("no radio nearby", async ({ page }, testInfo) => {
      await openRadio(page, testInfo, "&radio=none");
      await page.getByTestId("radio-pair").click();
      await expect(page.getByTestId("radio-no-ports")).toContainText("No radio nearby");
      await expect(page.getByTestId("radio-pair-pin")).toHaveCount(0);
      await fits(page);
      await shot(page, "nearby-none", testInfo);
    });
  });
}
