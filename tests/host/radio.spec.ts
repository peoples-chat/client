// SPDX-License-Identifier: AGPL-3.0-only
// The radios near a world's device: mock radios, plugged in where the fake has its own, and none paired. A computer
// finds its radio on a USB port, beside a serial adapter that is no radio; a phone finds two over Bluetooth. The
// fake's own tests of these screens are tests/browser/radio.spec.ts, radio-bluetooth.spec.ts and radio-mac.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

/** The settings' Radio page, and from there the page that lists what can be paired. */
async function toPairing(page: Page, search: string) {
  await page.goto(`/${search}`);
  await signUp(page, "Mia");
  await toSettings(page);
  await page.getByTestId("settings-radio").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-intro")).toBeVisible();
  await page.getByTestId("radio-pair").click();
  await expect(page.getByTestId("radio-pair-page")).toBeVisible();
}

const port = (page: Page, text: string) => page.getByTestId("radio-port").filter({ hasText: text });

test("a computer pairs the radio on its USB port, and the adapter beside it does not answer", async ({ page, makeWorld }) => {
  const world = await makeWorld({ computer: "linux" });
  await toPairing(page, world.search);
  await expect(page.getByTestId("radio-ports-usb").getByTestId("radio-port")).toHaveCount(2);
  await port(page, "CP2102").getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-pair-error")).toContainText("didn’t answer");
  await port(page, "T1000-E").getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by USB");
  await expect(page.getByTestId("radio-preset")).toHaveText("EU/UK (Narrow)");
  await expect(page.getByTestId("radio-preset-warning")).toHaveCount(0);

  // The core keeps the pairing, not the page.
  await page.reload();
  await toSettings(page);
  await page.getByTestId("settings-radio").click();
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by USB");
  await page.getByTestId("radio-card-open").click();
  await page.getByTestId("radio-forget").click();
  await page.getByTestId("radio-forget-dialog").getByTestId("confirm").click();
  await expect(page.getByTestId("radio-intro")).toBeVisible();
});

test("a phone finds two radios over Bluetooth and pairs the nearer one", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "" });
  await toPairing(page, world.search);
  const found = page.getByTestId("radio-port");
  await expect(found).toHaveCount(2);
  await expect(found.first()).toContainText("MeshCore-4F2A");
  await expect(found.last()).toContainText("MeshCore-91C7");
  await port(page, "MeshCore-4F2A").getByTestId("radio-pair-port").click();
  await expect(page.getByTestId("radio-settings")).toBeVisible();
  await expect(page.getByTestId("radio-connection")).toHaveText("Connected by Bluetooth");
});
