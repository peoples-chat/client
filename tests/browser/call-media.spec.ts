// SPDX-License-Identifier: AGPL-3.0-only
// A two-person voice call with media (#996), board 1.7.3: Mute reaches the media engine (the back end's; the fake plays
// it), the ringtone and the ringback play while a call rings and stop once it is taken, and the timer runs from the
// moment the engine says the connection is up. At both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/996/${name}-${project.name}.png`, animations: "disabled" });

interface Tones {
  /** The frequencies of every oscillator started, in order. */
  started: number[];
  contexts: number;
  closed: number;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Notes what the page plays through the Web Audio API.
  await page.addInitScript(() => {
    const tones = { started: [] as number[], contexts: 0, closed: 0 };
    Object.assign(window, { tones });
    const Real = window.AudioContext;
    class Noting extends Real {
      constructor() {
        super();
        tones.contexts += 1;
      }
      override createOscillator() {
        const oscillator = super.createOscillator();
        const start = oscillator.start.bind(oscillator);
        oscillator.start = (when?: number) => {
          tones.started.push(oscillator.frequency.value);
          start(when);
        };
        return oscillator;
      }
      override close() {
        tones.closed += 1;
        return super.close();
      }
    }
    window.AudioContext = Noting;
  });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  // The page's clock stands still and moves only when the test moves it: the fake back end answers and connects on it
  // and the tones repeat on it, so with a running clock a busy machine let a call move on before the test had read the
  // state it was in (#1073, #1075).
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
});

const tones = (page: Page) => page.evaluate(() => (window as unknown as { tones: Tones }).tones);

async function open(page: Page, call: "incoming" | "answered") {
  await page.goto(`/tests/browser/calls/index.html?call=${call}`);
  await page.clock.runFor(100);
}

const callId = (page: Page) => page.locator("[data-call-id]").first().getAttribute("data-call-id");

const isMuted = (page: Page, id: string) =>
  page.evaluate((call) => (window as unknown as { fake: { calling: { isMuted(id: string): boolean } } }).fake.calling.isMuted(call), id);

test("an incoming call rings with the ringtone, which stops when it is taken", async ({ page }, testInfo) => {
  await open(page, "incoming");
  const screen = page.getByTestId("call-incoming");
  await expect(screen).toHaveAttribute("data-tone", "ringtone");
  await expect.poll(async () => (await tones(page)).started).toEqual([440, 480]);
  await page.clock.runFor(4_000);
  await expect.poll(async () => (await tones(page)).started).toEqual([440, 480, 440, 480]);
  await shot(page, "incoming-ringing", testInfo);

  await page.getByTestId("call-accept").click();
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connecting");
  await expect(page.getByTestId("call-voice")).not.toHaveAttribute("data-tone");
  await expect.poll(async () => (await tones(page)).closed).toBe(1);
  await page.clock.runFor(10_000);
  expect((await tones(page)).started).toHaveLength(4);
});

test("an outgoing call gives the ringback until it is answered, then the timer runs", async ({ page }, testInfo) => {
  await open(page, "answered");
  const screen = page.getByTestId("call-voice");
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  await expect(screen).toHaveAttribute("data-tone", "ringback");
  await expect.poll(async () => (await tones(page)).started).toEqual([425]);
  await shot(page, "ringing-out", testInfo);

  // Answered after 2 s; the engine connects 1 s later.
  await page.clock.runFor(2_000);
  await expect(page.getByTestId("call-status")).toHaveText("Connecting…");
  await expect.poll(async () => (await tones(page)).closed).toBe(1);
  await page.clock.runFor(1_000);
  await expect(screen).toHaveAttribute("data-phase", "connected");
  await expect(page.getByTestId("call-status")).toHaveText("00:00");
  await page.clock.runFor(12_000);
  await expect(page.getByTestId("call-status")).toHaveText("00:12");
  expect((await tones(page)).started).toEqual([425]);
});

test("Mute turns the microphone off in the engine, and on again", async ({ page }, testInfo) => {
  await open(page, "answered");
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  const id = (await callId(page)) ?? "";
  const mute = page.getByTestId("call-mute");
  expect(await isMuted(page, id)).toBe(false);
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => isMuted(page, id)).toBe(true);
  await page.clock.runFor(31_000);
  await expect(page.getByTestId("call-status")).toHaveText("00:31");
  await expect(page.getByTestId("call-error")).toHaveCount(0);
  await shot(page, "voice-muted", testInfo);

  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => isMuted(page, id)).toBe(false);
});
