// SPDX-License-Identifier: AGPL-3.0-only
// The Radio channels filter of the chat list and an open channel (#510), with the fake back end's paired radio (#509). At
// both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/510/${name}-${project.name}.png`, animations: "disabled" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("without a radio there is no Radio channels chip", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/chats/index.html");
  await expect(page.getByTestId("list-filter-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("list-filter-archived")).toBeVisible();
  await expect(page.getByTestId("list-filter-radio")).toHaveCount(0);
  await shot(page, "no-radio", testInfo);
});

test("with a radio the chip is there, not chosen; it lists the channels, and a channel opens and sends", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/chats/index.html?radio");
  const radio = page.getByTestId("list-filter-radio");
  await expect(radio).toBeVisible();
  await expect(radio).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("list-filter-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("radio-channel-0")).toHaveCount(0);
  await shot(page, "chip-unselected", testInfo);

  await page.evaluate(() => {
    const fake = (window as unknown as { fake: { radio: { setChannels(c: { index: number; name: string }[]): void } } }).fake;
    fake.radio.setChannels([
      { index: 0, name: "Public" },
      { index: 1, name: "Harbour net" },
    ]);
  });
  await radio.click();
  await expect(radio).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("radio-channel-0")).toContainText("Sofie T1000: Loud and clear from the harbour");
  await expect(page.getByTestId("radio-channel-1")).toContainText("No messages yet");
  await expect(page.getByTestId("chat-scroller")).toHaveCount(0);
  await shot(page, "channels", testInfo);

  await page.getByTestId("radio-channel-0").click();
  await expect(page.getByTestId("radio-channel-note")).toBeVisible();
  await expect(page.getByTestId("radio-channel-sender").first()).toHaveText("Hilltop-Rpt");
  await page.getByTestId("radio-channel-text").fill("Heard you from the hill, 5 by 5.");
  await page.getByTestId("radio-channel-send").click();
  await expect(page.getByTestId("radio-channel-own")).toContainText("Heard you from the hill, 5 by 5.");
  await expect(page.getByTestId("radio-channel-text")).toHaveValue("");
  // The note stays at the top, in sight, above the messages.
  const note = await page.getByTestId("radio-channel-note").boundingBox();
  const messages = await page.getByTestId("radio-channel-messages").boundingBox();
  expect(note && messages && note.y + note.height <= messages.y + 1).toBe(true);
  await shot(page, "channel-open", testInfo);
});

test("when the radio disconnects the chip goes and the list is All again", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/chats/index.html?radio");
  await page.getByTestId("list-filter-radio").click();
  await expect(page.getByTestId("radio-channel-0")).toBeVisible();
  await page.evaluate(() => {
    const fake = (window as unknown as { fake: { radio: { unplug(path: string): void } } }).fake;
    // The paired radio's link ends, on the cable or over Bluetooth (FAKE_RADIO_PORT, FAKE_BLUETOOTH_PORT).
    for (const path of ["/dev/cu.usbmodem1101", "ble:C8:2B:96:0A:4F:2A"]) fake.radio.unplug(path);
  });
  await expect(page.getByTestId("list-filter-radio")).toHaveCount(0);
  await expect(page.getByTestId("list-filter-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("chat-scroller")).toBeVisible();
  await shot(page, "disconnected", testInfo);
});
