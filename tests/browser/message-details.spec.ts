// SPDX-License-Identifier: AGPL-3.0-only
// #1081: the message info from the message menu says how a message travelled: a relay message, a radio message (alone and
// with its relay copy) and the user's own, sent by radio. At both widths, light and dark, over the fake back end's radio.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1081/${name}-${project.name}.png`, animations: "disabled" });
const id = (number: number) => number.toString(16).padStart(32, "0");
// The design's chat 1, Astrid Holm, has a radio.
const astrid = 1;
const now = new Date("2026-12-04T21:44:00Z");
const seconds = now.getTime() / 1000;

interface Fake {
  receiveEvent(group: string, event: unknown): string;
  radio: {
    receiveByRadio(group: string, text: string, how?: { hops?: number | null; snrQuarterDb?: number | null }): string;
    radioCopyOf(group: string, messageIdHex: string, how?: { hops?: number | null; snrQuarterDb?: number | null }): void;
  };
}

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(now);
  await page.goto("/tests/browser/chats/index.html?radio");
  await page.getByTestId(`chat-${id(astrid)}`).click();
  await expect(page.getByTestId("conversation")).toBeVisible();
});

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
});

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

const bubble = (page: Page, text: string) => page.getByTestId("conversation").getByTestId("bubble").filter({ hasText: text }).last();

/** Opens the message's menu (a right-click, as on a computer; a long press opens the same) and its Info. */
async function openInfo(page: Page, message: Locator) {
  await message.click({ button: "right" });
  const menu = page.getByTestId("action-menu");
  await expect(menu).toBeVisible();
  await menu.getByTestId("action-info").click();
  const sheet = page.getByRole("dialog", { name: "Message info" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** A text of Astrid's that came by relay: sent two minutes ago by her clock, received a minute later here. */
async function receiveByRelay(page: Page, text: string): Promise<string> {
  return page.evaluate(
    ({ group, text, at }) => {
      const fake = (window as unknown as { fake: Fake }).fake;
      const sender = "1".padStart(64, "0");
      const contentTokens = { blocks: [{ type: "paragraph", inlines: [{ type: "text", content: text }] }], truncated: false, blankLinesBefore: [0] };
      return fake.receiveEvent(group, { timeline: { sender, plaintext: text, contentTokens, timelineAt: at - 120, receivedAt: at - 60 } });
    },
    { group: id(astrid), text, at: seconds },
  );
}

test("a relay message: Sent by the sender's clock and Received here, and no route", async ({ page }, testInfo) => {
  await receiveByRelay(page, "The mast is finally up.");
  const sheet = await openInfo(page, bubble(page, "The mast is finally up."));
  await expect(sheet.getByTestId("info-sent")).toHaveText("SentDecember 4, 2026 at 9:42:00 PM");
  await expect(sheet.getByTestId("info-received")).toHaveText("ReceivedDecember 4, 2026 at 9:43:00 PM");
  await expect(sheet.getByTestId("info-received-radio")).toHaveCount(0);
  await expect(sheet.getByTestId("info-route")).toHaveCount(0);
  await expect(sheet.getByTestId("info-relays")).toHaveCount(0);
  await expect(sheet).not.toContainText("Unknown");
  await fits(page);
  await shot(page, "relay", testInfo);
});

test("a radio message: Received by radio, its hops and the last hop's signal", async ({ page }, testInfo) => {
  await page.context().setOffline(true);
  await expect(page.getByTestId("radio-reach")).toHaveText("Reachable by radio", { timeout: 10_000 });
  await page.evaluate((group) => {
    const fake = (window as unknown as { fake: Fake }).fake;
    fake.radio.receiveByRadio(group, "Power is out on the whole street. Are you okay?", { hops: 2, snrQuarterDb: 38 });
  }, id(astrid));
  const message = bubble(page, "Power is out on the whole street.");
  await expect(message.getByTestId("message-radio")).toHaveText("Radio");
  const sheet = await openInfo(page, message);
  // The packet's time, by Astrid's clock (the fake's is a minute after the chat's last message).
  await expect(sheet.getByTestId("info-sent")).toHaveText(/^SentDecember 4, 2026 at \d{1,2}:\d\d:00 PM$/);
  await expect(sheet.getByTestId("info-received-radio")).toHaveText("Received by radioDecember 4, 2026 at 9:44:00 PM");
  // MDK doesn't have it yet: nothing came by relay.
  await expect(sheet.getByTestId("info-received")).toHaveCount(0);
  await expect(sheet.getByRole("heading", { name: "Route" })).toBeVisible();
  await expect(sheet.getByTestId("info-hops")).toHaveText("Hops2 hops");
  await expect(sheet.getByTestId("info-snr")).toHaveText("Signal, last hopSNR 9.5 dB");
  await fits(page);
  await shot(page, "radio", testInfo);
});

test("a message that came both ways: by relay and by radio, each with its time; what the radio didn't tell is left out", async ({
  page,
}, testInfo) => {
  const messageIdHex = await receiveByRelay(page, "Meet at the hut at three.");
  await page.evaluate(
    ({ group, messageIdHex }) => {
      const fake = (window as unknown as { fake: Fake }).fake;
      // Along a known route: the radio tells no hops.
      fake.radio.radioCopyOf(group, messageIdHex, { hops: null, snrQuarterDb: -22 });
    },
    { group: id(astrid), messageIdHex },
  );
  const message = bubble(page, "Meet at the hut at three.");
  await expect(message.getByTestId("message-radio")).toHaveText("Radio");
  const sheet = await openInfo(page, message);
  await expect(sheet.getByTestId("info-received")).toHaveText("Received by serverDecember 4, 2026 at 9:43:00 PM");
  await expect(sheet.getByTestId("info-received-radio")).toHaveText("Received by radioDecember 4, 2026 at 9:44:00 PM");
  await expect(sheet.getByTestId("info-hops")).toHaveCount(0);
  await expect(sheet.getByTestId("info-snr")).toHaveText("Signal, last hopSNR -5.5 dB");
  await fits(page);
  await shot(page, "both", testInfo);
});

test("an own message sent by radio: waiting for a relay, confirmed by the other radio with when, then sent to the relays", async ({
  page,
}, testInfo) => {
  await page.context().setOffline(true);
  await expect(page.getByTestId("radio-reach")).toHaveText("Reachable by radio", { timeout: 10_000 });
  await page.getByTestId("composer-text").fill("All fine here. Check on Jonas.");
  await page.getByTestId("composer-send").click();
  const message = bubble(page, "All fine here.");
  await expect(message.getByRole("img", { name: "Confirmed by the other radio" })).toBeVisible();
  const sheet = await openInfo(page, message);
  await expect(sheet.getByTestId("info-sent")).toHaveText(/^SentDecember 4, 2026 at \d{1,2}:\d\d:00 PM$/);
  await expect(sheet.getByTestId("info-relays")).toHaveText("ServersSending…");
  await expect(sheet.getByTestId("info-radio")).toHaveText("Confirmed by radioDecember 4, 2026 at 9:44:00 PM");
  await expect(sheet.getByTestId("info-route")).toHaveCount(0);
  await fits(page);
  await shot(page, "own", testInfo);

  // A relay is back: the relay copy goes, and the sheet says so.
  await page.context().setOffline(false);
  await expect(sheet.getByTestId("info-relays")).toHaveText("ServersSent");
  await expect(sheet.getByTestId("info-radio")).toHaveText("Confirmed by radioDecember 4, 2026 at 9:44:00 PM");
});

test("Danish: the rows of a radio message", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("appearance.language", "da"));
  await page.reload();
  await page.getByTestId(`chat-${id(astrid)}`).click();
  await page.context().setOffline(true);
  await expect(page.getByTestId("radio-reach")).toBeVisible({ timeout: 10_000 });
  await page.evaluate((group) => {
    const fake = (window as unknown as { fake: Fake }).fake;
    fake.radio.receiveByRadio(group, "Strømmen er gået.", { hops: 0, snrQuarterDb: 38 });
  }, id(astrid));
  const message = bubble(page, "Strømmen er gået.");
  await message.click({ button: "right" });
  await page.getByTestId("action-menu").getByTestId("action-info").click();
  const sheet = page.getByRole("dialog", { name: "Beskedinfo" });
  await expect(sheet.getByTestId("info-received-radio")).toContainText("Modtaget via radio");
  await expect(sheet.getByRole("heading", { name: "Rute" })).toBeVisible();
  await expect(sheet.getByTestId("info-hops")).toHaveText("HopDirekte");
  await expect(sheet.getByTestId("info-snr")).toHaveText("Signal, sidste hopSNR 9,5 dB");
});
