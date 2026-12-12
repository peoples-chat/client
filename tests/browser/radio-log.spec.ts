// SPDX-License-Identifier: AGPL-3.0-only
// The radio log (#498): This radio → Advanced → Radio log, at both widths, light and dark, over the fake back end's Android
// phone with a radio paired over Bluetooth, whose link drops once and comes back.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/498/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("This radio's Advanced opens the radio log: the link's events newest first, to copy or share", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1&phone=android&radioDrop");
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-radio").click();
  await page.getByTestId("radio-pair").click();
  await page.getByTestId("radio-ports-bluetooth").getByTestId("radio-port").first().getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by Bluetooth");
  await page.getByTestId("harness-radio-drop").dispatchEvent("click");

  await page.getByTestId("radio-card-open").click();
  const advanced = page.getByTestId("this-radio-advanced");
  await advanced.scrollIntoViewIfNeeded();
  await expect(advanced).toContainText("Advanced");
  await expect(advanced.getByTestId("this-radio-log")).toHaveText("Radio log");
  await fits(page);
  await shot(page, "this-radio-advanced", testInfo);

  await advanced.getByTestId("this-radio-log").click();
  const lines = page.getByTestId("radio-log-lines").locator(".radio-log-text");
  await expect(lines.first()).toHaveText("reconnected: the paired radio is back");
  await expect(page.getByTestId("radio-log-lines")).toContainText("link lost: the phone says the radio's Bluetooth link ended");
  await expect(page.getByTestId("radio-log-lines")).toContainText("scan found 2: MeshCore-4F2A (C8:2B:96:0A:4F:2A, -58 dBm)");
  await expect(page.getByTestId("radio-log-copy")).toBeEnabled();
  await expect(page.getByTestId("radio-log-share")).toBeEnabled();
  await fits(page);
  await shot(page, "radio-log", testInfo);
});
