// SPDX-License-Identifier: AGPL-3.0-only
// Checking the radio's settings (#487): after pairing, the sheet with the suggested settings; on This radio, the Settings
// row, the country and the quiet notice when the contacts move. At both widths, light and dark, over the fake back end,
// which knows Denmark's limits only. The device's region is Playwright's locale: `en-DK` is English text in Denmark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/487/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

/** Pairs the radio on the USB port, with `query` telling the fake what it is. */
async function pair(page: Page, testInfo: TestInfo, query = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1${query}`);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-radio").click();
  await page.getByTestId("radio-pair").click();
  await page.getByTestId("radio-ports-usb").getByTestId("radio-port").first().getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
}

async function openThisRadio(page: Page) {
  await page.getByTestId("radio-card-open").click();
  await expect(page.getByTestId("this-radio")).toBeVisible();
}

const sheet = (page: Page) => page.getByTestId("radio-settings-sheet");

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.describe("in Denmark", () => {
  test.use({ locale: "en-DK" });

  test("no suggestion: a radio set as most contacts gets no sheet, and This radio says so", async ({ page }, testInfo) => {
    await pair(page, testInfo);
    await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
    await expect(sheet(page)).toHaveCount(0);
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("EU/UK (Narrow), as most of your contacts");
    await expect(page.getByTestId("radio-settings-review")).toHaveCount(0);
    await expect(page.getByTestId("radio-country-value")).toHaveText("Denmark");
    await expect(page.getByTestId("radio-country-row")).toContainText("From this device’s region");
    await expect(sheet(page)).toHaveCount(0);
    await fits(page);
    await shot(page, "this-radio-matches", testInfo);
  });

  test("a suggestion from the contacts after pairing; Keep mine leaves the radio as it is", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far");
    await expect(sheet(page)).toBeVisible();
    await expect(page.getByTestId("radio-settings-illegal")).toHaveCount(0);
    await expect(page.getByTestId("radio-settings-current")).toContainText("869.525 MHz, 250 kHz, SF11, CR 4/5");
    await expect(page.getByTestId("radio-settings-current")).toContainText("22 dBm transmit power");
    await expect(page.getByTestId("radio-settings-suggested")).toContainText("EU/UK (Narrow)");
    await expect(page.getByTestId("radio-settings-suggested")).toContainText("869.618 MHz, 62.5 kHz, SF8, CR 4/8");
    await expect(page.getByTestId("radio-settings-why")).toHaveText("2 of your 2 contacts with a radio use EU/UK (Narrow).");
    await expect(page.getByTestId("radio-settings-power")).toHaveText("The transmit power stays as it is.");
    await expect(page.getByTestId("radio-settings-country")).toHaveText("Checked for Denmark, from this device’s region.");
    await expect(page.getByTestId("radio-settings-use")).toHaveText("Use these settings");
    await expect(page.getByTestId("radio-settings-keep-hint")).toHaveText(
      "Your radio then reaches only radios set the same way.",
    );
    await shot(page, "after-pairing-contacts", testInfo);

    await page.getByTestId("radio-settings-keep").click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId("radio-preset")).toHaveText("869.525 MHz, 250 kHz, SF11, CR 4/5");
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Differs from most of your contacts");
    await expect(page.getByTestId("radio-settings-moved")).toHaveCount(0);
    await fits(page);
    await shot(page, "this-radio-differs", testInfo);
    // Review offers the same, later.
    await page.getByTestId("radio-settings-review").click();
    await expect(page.getByTestId("radio-settings-why")).toHaveText("2 of your 2 contacts with a radio use EU/UK (Narrow).");
  });

  test("a suggestion from the community, with too few contacts for a consensus", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far&radioContacts=one");
    await expect(page.getByTestId("radio-settings-suggested")).toContainText("EU/UK (Narrow)");
    await expect(page.getByTestId("radio-settings-why")).toHaveText(
      "It’s the preset of the community in Denmark (meshguide.dk).",
    );
    await shot(page, "after-pairing-community", testInfo);
    await page.getByTestId("radio-settings-keep").click();
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Differs from the community preset in Denmark");
  });

  test("an illegal setting comes first and plainly, and Keep mine says what it means", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=upper");
    const illegal = page.getByTestId("radio-settings-illegal");
    await expect(illegal).toHaveText("Not allowed in Denmark: 22 dBm is more than the 13.97 dBm allowed in 869.7–870 MHz.");
    // First: above the comparison.
    const [noteTop, compareTop] = await Promise.all([
      illegal.evaluate((element) => element.getBoundingClientRect().top),
      page.getByTestId("radio-settings-current").evaluate((element) => element.getBoundingClientRect().top),
    ]);
    expect(noteTop).toBeLessThan(compareTop);
    await expect(page.getByTestId("radio-settings-suggested")).toContainText("EU/UK (Narrow)");
    await expect(page.getByTestId("radio-settings-keep-hint")).toHaveText(
      "Your radio then keeps sending outside the limits of Denmark. That is your responsibility.",
    );
    await shot(page, "after-pairing-illegal", testInfo);

    // Keep mine stays possible.
    await page.getByTestId("radio-settings-keep").click();
    await expect(sheet(page)).toHaveCount(0);
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Not allowed in Denmark");
    await expect(page.getByTestId("radio-settings-row-legal")).toContainText("Not allowed in Denmark: 22 dBm");
    await expect(page.getByTestId("radio-settings-review")).toBeVisible();
    await fits(page);
    await shot(page, "this-radio-illegal", testInfo);
  });

  test("apply succeeds: the values read back, and the radio is on the contacts' preset", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far");
    await page.getByTestId("radio-settings-use").click();
    const applied = page.getByTestId("radio-settings-applied");
    await expect(applied).toContainText("Done. The radio reports these settings now:");
    await expect(page.getByTestId("radio-settings-read-back")).toContainText("869.618 MHz, 62.5 kHz, SF8, CR 4/8");
    await expect(page.getByTestId("radio-settings-read-back")).toContainText("22 dBm transmit power");
    await shot(page, "apply-succeeded", testInfo);
    await page.getByTestId("radio-settings-done").click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
    await expect(page.getByTestId("radio-preset-warning")).toHaveCount(0);
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("EU/UK (Narrow), as most of your contacts");
  });

  test("apply fails: what happened, that nothing changed, and Try again", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far&radioApply=refuse");
    await page.getByTestId("radio-settings-use").click();
    await expect(page.getByTestId("radio-settings-failed")).toHaveText(
      "The radio refused the new settings. Nothing changed.",
    );
    await expect(page.getByTestId("radio-settings-use")).toHaveText("Try again");
    await expect(page.getByTestId("radio-settings-keep")).toHaveText("Close");
    await shot(page, "apply-failed", testInfo);
    await page.getByTestId("radio-settings-keep").click();
    await expect(page.getByTestId("radio-preset")).toHaveText("869.525 MHz, 250 kHz, SF11, CR 4/5");
  });

  test("the radio says yes and keeps its own settings: the read-back says so", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far&radioApply=ignore");
    await page.getByTestId("radio-settings-use").click();
    await expect(page.getByTestId("radio-settings-failed")).toHaveText(
      "The radio answered, but it still reports its own settings: 869.525 MHz, 250 kHz, SF11, CR 4/5. Nothing changed.",
    );
  });

  test("when the contacts move later, one quiet notice on This radio, never a sheet", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&contactsMove");
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("EU/UK (Narrow), as most of your contacts");
    await expect(page.getByTestId("radio-settings-moved")).toHaveCount(0);
    await page.getByTestId("harness-contacts-move").dispatchEvent("click");
    const moved = page.getByTestId("radio-settings-moved");
    await expect(moved).toHaveText(/Most of your contacts now use 869\.525 MHz, 250 kHz, SF11, CR 4\/5\./);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Differs from most of your contacts");
    await expect(sheet(page)).toHaveCount(0);
    await fits(page);
    await shot(page, "this-radio-contacts-moved", testInfo);
    // Review opens the sheet only when asked; Not now leaves the notice gone for this move.
    await page.getByTestId("radio-settings-moved-review").click();
    await expect(page.getByTestId("radio-settings-suggested")).toContainText("869.525 MHz, 250 kHz, SF11, CR 4/5");
    await page.getByTestId("radio-settings-keep").click();
    await expect(moved).toHaveCount(0);
    // Seen: not told again when This radio opens again; the row still says it differs.
    if (isDesktop(testInfo)) await page.getByTestId("settings-radio").click();
    else await page.getByTestId("main").getByTestId("back").click();
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Differs from most of your contacts");
    await expect(moved).toHaveCount(0);
  });

  test("Not now puts the notice away", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&contactsMove");
    await openThisRadio(page);
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("EU/UK (Narrow), as most of your contacts");
    await page.getByTestId("harness-contacts-move").dispatchEvent("click");
    await page.getByTestId("radio-settings-moved-dismiss").click();
    await expect(page.getByTestId("radio-settings-moved")).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
  });
});

test.describe("in another country", () => {
  test.use({ locale: "en-US" });

  test("a line says which country is assumed, and another can be chosen", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=far");
    // Nothing to check against for the United States: no sheet after pairing.
    await expect(sheet(page)).toHaveCount(0);
    await openThisRadio(page);
    await expect(page.getByTestId("radio-country-value")).toHaveText("United States");
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText(
      "869.525 MHz, 250 kHz, SF11, CR 4/5. The app has no settings list for United States, so nothing is checked.",
    );
    await page.getByTestId("radio-country-row").click();
    const countries = page.getByTestId("radio-country-sheet");
    await expect(countries.getByTestId("radio-country-device")).toContainText("This device’s region (United States)");
    await shot(page, "country-choice", testInfo);
    await countries.getByTestId("radio-country-DK").click();
    await expect(countries).toHaveCount(0);
    await expect(page.getByTestId("radio-country-value")).toHaveText("Denmark");
    await expect(page.getByTestId("radio-country-row")).toContainText("Chosen by you");
    await expect(page.getByTestId("radio-settings-row-text")).toHaveText("Differs from most of your contacts");
    await page.getByTestId("radio-settings-review").click();
    await expect(page.getByTestId("radio-settings-country")).toHaveText("Checked for Denmark, as you chose.");
    // Back to the region.
    await page.getByTestId("radio-settings-country-change").click();
    await page.getByTestId("radio-country-device").click();
    await expect(page.getByTestId("radio-settings-country")).toHaveText("Checked for United States, from this device’s region.");
  });
});

test.describe("in Danish", () => {
  test.use({ locale: "da-DK" });

  test("the sheet after pairing is in Danish", async ({ page }, testInfo) => {
    await pair(page, testInfo, "&radio=upper");
    await expect(page.getByTestId("radio-settings-illegal")).toContainText("Ikke tilladt i Danmark");
    await expect(page.getByTestId("radio-settings-use")).toHaveText("Brug disse indstillinger");
    await expect(page.getByTestId("radio-settings-keep")).toHaveText("Behold mine");
    await shot(page, "after-pairing-danish", testInfo);
  });
});
