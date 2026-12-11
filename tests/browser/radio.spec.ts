// SPDX-License-Identifier: AGPL-3.0-only
// The Radio row in Settings, the Radio settings and pairing a radio over USB (#1031): boards 1.8.1, 1.8.5, 1.8.6 and
// 2.1.7, at both widths, light and dark, over the fake back end's radio.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1031/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openRadio(page: Page, testInfo: TestInfo, query = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1${query}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await expect(page.getByTestId("settings-radio")).toBeVisible();
  await page.getByTestId("settings-radio").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
}

async function pair(page: Page, port: string) {
  await page.getByTestId("radio-pair").click();
  await expect(page.getByTestId("radio-pair-page")).toBeVisible();
  await page.getByTestId("radio-port").filter({ hasText: port }).getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the Radio row is in the settings, after Chats and storage (U13)", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  const rows = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button");
  await expect(rows.nth(6)).toHaveText("Radio");
  await expect(rows.nth(5)).toHaveText("Chats and storage");
  await fits(page);
  await shot(page, "settings-row", testInfo);
});

// Short before pairing (UI spec U23, #427, board 7.10.1): two sentences and Pair a radio.
test("without a radio: two sentences and Pair a radio", async ({ page }, testInfo) => {
  await openRadio(page, testInfo);
  await expect(page.getByTestId("radio-intro")).toHaveText(
    "Pair a MeshCore radio to keep chatting when the internet is down. Short texts then go by radio to contacts whose radio is in range.",
  );
  await expect(page.getByTestId("radio-pair")).toContainText("Pair a radio");
  for (const gone of ["radio-by-mesh", "radio-heard", "radio-changes", "radio-privacy-row", "radio-card"]) {
    await expect(page.getByTestId(gone)).toHaveCount(0);
  }
  await fits(page);
  await page.screenshot({ path: `evidence/427/radio-intro-${testInfo.project.name}.png`, animations: "disabled" });
});

test("pairing over USB, then the radio card, Pair another radio and Heard recently", async ({ page }, testInfo) => {
  await openRadio(page, testInfo);
  await page.getByTestId("radio-pair").click();
  await expect(page.getByTestId("radio-pair-page")).toBeVisible();
  // The fake computer is a Mac, which lists the radios nearby too (#1045).
  await expect(page.getByTestId("radio-ports-usb").getByTestId("radio-port")).toHaveCount(2);
  await expect(page.getByTestId("radio-contacts-use")).toContainText("MeshCore 2, Meshtastic 1.");
  await fits(page);
  await shot(page, "pair", testInfo);

  // A device that isn't a radio.
  await page.getByTestId("radio-port").filter({ hasText: "CP2102" }).getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-pair-error")).toContainText("didn’t answer");
  await shot(page, "pair-error", testInfo);

  await page.getByTestId("radio-port").filter({ hasText: "T1000-E" }).getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by USB");
  await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
  await expect(page.getByTestId("radio-shared-with")).toHaveText("Direct contacts");
  await expect(page.getByTestId("radio-pair")).toContainText("Pair another radio");
  await expect(page.getByTestId("radio-heard-row")).toHaveCount(2);
  await expect(page.getByTestId("radio-preset-warning")).toHaveCount(0);
  await fits(page);
  await shot(page, "radio-paired", testInfo);

  // Forget is on This radio, behind the card's chevron (#1071).
  await expect(page.getByTestId("radio-forget")).toHaveCount(0);
  await page.getByTestId("radio-card-open").click();
  await page.getByTestId("radio-forget").click();
  await expect(page.getByTestId("radio-forget-dialog")).toBeVisible();
  await shot(page, "forget", testInfo);
  await page.getByTestId("radio-forget-dialog").getByTestId("confirm").click();
  await expect(page.getByTestId("radio-intro")).toBeVisible();
});

test("Heard recently tells the hops of the route: 2 hops, direct (#1070)", async ({ page }, testInfo) => {
  await openRadio(page, testInfo);
  await pair(page, "T1000-E");
  const rows = page.getByTestId("radio-heard-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("5 minutes ago, 2 hops");
  await expect(rows.nth(1)).toContainText("12 minutes ago, direct");
  await page.getByTestId("radio-heard").scrollIntoViewIfNeeded();
  await fits(page);
  await page.screenshot({ path: `evidence/1070/radio-heard-hops-${testInfo.project.name}.png`, animations: "disabled" });
});

test("a radio on another preset: the warning", async ({ page }, testInfo) => {
  await openRadio(page, testInfo, "&radio=far");
  await pair(page, "/dev/cu.usbmodem1101");
  await expect(page.getByTestId("radio-name")).toHaveText("Far radio");
  await expect(page.getByTestId("radio-preset")).toHaveText("869.525 MHz, 250 kHz, SF11, CR 4/5");
  await expect(page.getByTestId("radio-preset-warning")).toBeVisible();
  await fits(page);
  await shot(page, "radio-other-preset", testInfo);
});
