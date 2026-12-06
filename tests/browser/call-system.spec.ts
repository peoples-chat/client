// SPDX-License-Identifier: AGPL-3.0-only
// The phone call plugin (#1000) as the call screens (boards 1.7.2 and 1.7.3) show it: on a phone the system rings an
// incoming call, so the app plays no ringtone of its own; Speaker moves the sound to the loudspeaker and back through the
// plugin; the system's call screen and headsets change Speaker and Mute on the app's screen too. On a computer Speaker
// stays the app's own switch. At both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1000/${name}-${project.name}.png`, animations: "disabled" });

interface Fake {
  calling: {
    routeOf(id: string): string | null;
    isMuted(id: string): boolean;
    system(id: string, change: { route?: string; muted?: boolean }): void;
  };
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Notes the tones the page starts through the Web Audio API.
  await page.addInitScript(() => {
    const started: number[] = [];
    Object.assign(window, { started });
    const Real = window.AudioContext;
    class Noting extends Real {
      override createOscillator() {
        const oscillator = super.createOscillator();
        const start = oscillator.start.bind(oscillator);
        oscillator.start = (when?: number) => {
          started.push(oscillator.frequency.value);
          start(when);
        };
        return oscillator;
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

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/calls/index.html?${query}`);
  await page.clock.runFor(100);
}

const started = (page: Page) => page.evaluate(() => (window as unknown as { started: number[] }).started);
const callId = async (page: Page) => (await page.locator("[data-call-id]").first().getAttribute("data-call-id")) ?? "";
const routeOf = (page: Page, id: string) =>
  page.evaluate((call) => (window as unknown as { fake: Fake }).fake.calling.routeOf(call), id);
const system = (page: Page, id: string, change: { route?: string; muted?: boolean }) =>
  page.evaluate(([call, what]) => (window as unknown as { fake: Fake }).fake.calling.system(call, what), [id, change] as const);

async function connected(page: Page, query: string) {
  await open(page, query);
  // Answered after 2 s; the engine connects 1 s later.
  await page.clock.runFor(3_000);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "connected");
  return callId(page);
}

test("on a phone the system rings an incoming call: the app shows it without a ringtone of its own", async ({ page }, testInfo) => {
  await open(page, "phone&call=incoming");
  const screen = page.getByTestId("call-incoming");
  await expect(screen).toBeVisible();
  await expect(screen).not.toHaveAttribute("data-tone");
  await page.clock.runFor(4_000);
  expect(await started(page)).toEqual([]);
  await shot(page, "phone-incoming", testInfo);
});

test("on a phone an outgoing call still gives the ringback", async ({ page }) => {
  await open(page, "phone&call=answered");
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-tone", "ringback");
  await expect.poll(() => started(page)).toEqual([425]);
});

test("on a phone Speaker moves the sound to the loudspeaker and back", async ({ page }, testInfo) => {
  const id = await connected(page, "phone&call=answered");
  const speaker = page.getByTestId("call-speaker");
  await expect(speaker).toHaveAttribute("aria-pressed", "false");
  expect(await routeOf(page, id)).toBe("earpiece");
  await speaker.click();
  await expect(speaker).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => routeOf(page, id)).toBe("speaker");
  await expect(page.getByTestId("call-error")).toHaveCount(0);
  await shot(page, "phone-speaker-on", testInfo);

  await speaker.click();
  await expect(speaker).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => routeOf(page, id)).toBe("earpiece");
});

test("on a phone the system's call screen and a headset change Speaker and Mute on the app's screen", async ({ page }, testInfo) => {
  const id = await connected(page, "phone=android&call=answered");
  const speaker = page.getByTestId("call-speaker");
  const mute = page.getByTestId("call-mute");
  await system(page, id, { route: "speaker" });
  await page.clock.runFor(10);
  await expect(speaker).toHaveAttribute("aria-pressed", "true");
  // A Bluetooth headset comes: the sound goes there, and Speaker is off.
  await system(page, id, { route: "bluetooth" });
  await page.clock.runFor(10);
  await expect(speaker).toHaveAttribute("aria-pressed", "false");
  // Mute on the system's call screen.
  await system(page, id, { muted: true });
  await page.clock.runFor(10);
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await shot(page, "phone-system-muted", testInfo);
  await system(page, id, { muted: false });
  await page.clock.runFor(10);
  await expect(mute).toHaveAttribute("aria-pressed", "false");
});

test("on a computer Speaker is the app's own switch: the sound stays where the computer's settings say", async ({ page }, testInfo) => {
  const id = await connected(page, "call=answered");
  const speaker = page.getByTestId("call-speaker");
  await speaker.click();
  await expect(speaker).toHaveAttribute("aria-pressed", "true");
  expect(await routeOf(page, id)).toBe("earpiece");
  await shot(page, "computer-speaker", testInfo);
});
