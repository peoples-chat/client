// SPDX-License-Identifier: AGPL-3.0-only
// Voice messages (#238): recording with a hold, a lock and a slide to cancel on a phone, with a click on a desktop; the voice note
// in the draft; playing with the waveform and the speed. Over the fake, with a fake microphone, at both widths, light and dark.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/238/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

async function open(page: Page, search = "") {
  await page.goto(`/tests/browser/voice/index.html?${search}`);
  await page.getByTestId("open-chat").click();
  await expect(page.getByTestId("voice-message")).toHaveCount(2);
  // The mic waits for the draft.
  await expect(page.getByTestId("voice-mic")).toBeEnabled();
}

const mic = (page: Page) => page.getByTestId("voice-mic");
const messages = (page: Page) => page.getByTestId("voice-message");
const status = (page: Page) => page.getByTestId("voice-status");
const microphone = (page: Page) =>
  page.evaluate(() => {
    const { started, discarded, live } = (window as unknown as { mic: { started: number; discarded: number; live: number } }).mic;
    return { started, discarded, live };
  });
const stagedVoice = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { fake: { calls(name: string): unknown[][] } }).fake
      .calls("stageDraftAttachment")
      .map((call) => call[2] as { voice: boolean; durationSeconds: number; waveformSamples: number[]; fileName: string }),
  );

/** Puts the pointer on the mic and holds it down. */
async function pressMic(page: Page) {
  const box = await mic(page).boundingBox();
  if (!box) throw new Error("No mic");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  return { x, y };
}

/** Waits until the recording is at least this long. */
async function waitForRecording(page: Page, seconds = 1) {
  const elapsed = page.getByTestId("voice-elapsed");
  await expect(async () => {
    const [minutes = "0", rest = "0"] = ((await elapsed.textContent()) ?? "").split(":");
    expect(Number(minutes) * 60 + Number(rest)).toBeGreaterThanOrEqual(seconds);
  }).toPass({ timeout: 10_000 });
}

test.describe("a voice message in a bubble", () => {
  test("shows play, its waveform, the time it lasts and the speed, as it came and as it was sent", async ({ page }, testInfo) => {
    await open(page);
    const [received, sent] = [messages(page).first(), messages(page).last()];
    await expect(received.getByTestId("voice-time")).toHaveText("0:09");
    await expect(sent.getByTestId("voice-time")).toHaveText("0:04");
    await expect(received.getByRole("button", { name: "Play audio message" })).toBeVisible();
    await expect(received.getByRole("button", { name: "Playback speed, 1x" })).toHaveText("1x");
    // The waveform is decoded here: its bars are not all alike.
    const heights = await received.getByTestId("voice-wave").locator("span").evaluateAll((bars) => bars.map((bar) => bar.clientHeight));
    expect(heights.length).toBeGreaterThan(12);
    expect(new Set(heights).size).toBeGreaterThan(3);
    await shot(page, "bubbles", testInfo);
  });

  test("plays and pauses, counts down, cycles its speed and starts again at its end", async ({ page }, testInfo) => {
    await page.clock.install({ time: new Date("2026-03-02T09:30:00Z") });
    await open(page);
    const sent = messages(page).last();
    const speed = sent.getByTestId("voice-speed");
    await speed.click();
    await expect(speed).toHaveText("1.5x");
    await speed.click();
    await expect(speed).toHaveText("2x");
    await sent.getByRole("button", { name: "Play audio message" }).click();
    await expect(sent).toHaveAttribute("data-state", "playing");
    await expect(sent.getByRole("button", { name: "Pause audio message" })).toBeVisible();
    await page.clock.runFor(1200);
    await expect(sent.getByTestId("voice-wave").locator(".voice-bar-played").nth(1)).toBeAttached();
    await shot(page, "playing", testInfo);
    // Four seconds at twice the speed: over in two, and back at the start with the whole time.
    await expect(sent).not.toHaveAttribute("data-state", "playing", { timeout: 10_000 });
    await expect(sent.getByTestId("voice-time")).toHaveText("0:04");
    await expect(sent.getByRole("button", { name: "Play audio message" })).toBeVisible();
    await expect(speed).toHaveText("2x");
    await speed.click();
    await expect(speed).toHaveText("1x");
  });

  test("waits with a spinner while it downloads, and offers to try again when that failed", async ({ page }, testInfo) => {
    await open(page, "hold=requestAutomaticAttachment&hold=requestExplicitAttachment");
    const received = messages(page).first();
    await expect(received.getByTestId("voice-time")).toHaveCount(0);
    await received.getByTestId("voice-play").click();
    await expect(received.getByTestId("voice-play")).toHaveAttribute("aria-busy", "true");
    await shot(page, "downloading", testInfo);

    await open(page, "hold=requestAutomaticAttachment&refuse=requestExplicitAttachment");
    const again = messages(page).first();
    await again.getByTestId("voice-play").click();
    await expect(again.getByRole("button", { name: "Retry download" })).toBeVisible();
    await expect(again).toHaveAttribute("data-state", "failed");
    await shot(page, "download-failed", testInfo);
  });

  // #955: as `stopPlayback` cancels `playbackLoadTask` in White Noise, a press still downloading is dropped when the bubble goes.
  test("tapped while it downloads, it does not start playing once it scrolled away", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      Object.assign(window, { played: 0 });
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        (window as unknown as { played: number }).played += 1;
        return play.call(this);
      };
    });
    await page.goto("/tests/browser/voice/index.html");
    await page.evaluate(() => {
      const fake = (window as unknown as { fake: { hold(name: string): { release(): void } } }).fake;
      fake.hold("requestAutomaticAttachment");
      Object.assign(window, { download: fake.hold("requestExplicitAttachment") });
    });
    await page.getByTestId("open-chat").click();
    const received = messages(page).first();
    await received.getByTestId("voice-play").click();
    await expect(received.getByTestId("voice-play")).toHaveAttribute("aria-busy", "true");

    // Out of sight, as a scroll takes it; then the download finishes.
    await received.evaluate(
      (bubble) =>
        new Promise<void>((gone) => {
          // Observers report in the order they were made: once this one says it is out of sight, the bubble's has too.
          const seen = new IntersectionObserver((entries) => {
            if (entries.at(-1)?.isIntersecting === false) {
              seen.disconnect();
              gone();
            }
          });
          bubble.style.transform = "translateY(-100000px)";
          seen.observe(bubble);
        }),
    );
    await page.evaluate(() => new Promise((frame) => requestAnimationFrame(() => setTimeout(frame, 100))));
    await page.evaluate(() => (window as unknown as { download: { release(): void } }).download.release());
    await expect(received).toHaveAttribute("data-state", "ready");
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { played: number }).played)).toBe(0);
    await expect(received).not.toHaveAttribute("data-state", "playing");
    await expect(received).not.toHaveAttribute("data-state", "failed");

    // Back in sight, a press plays it.
    await received.evaluate((bubble) => {
      bubble.style.transform = "";
    });
    await received.getByRole("button", { name: "Play audio message" }).click();
    await expect(received).toHaveAttribute("data-state", "playing");
    expect(await page.evaluate(() => (window as unknown as { played: number }).played)).toBe(1);
    await page.screenshot({ path: `evidence/955/played-after-return-${testInfo.project.name}.png` });
  });
});

test.describe("recording on a phone", () => {
  test.beforeEach(({}, testInfo) => test.skip(isDesktop(testInfo), "A phone holds the mic"));

  test("a hold records, and letting go sends it", async ({ page }, testInfo) => {
    await open(page);
    await expect(mic(page)).toHaveAccessibleName("Voice message");
    await pressMic(page);
    await expect(status(page)).toBeVisible();
    await expect(page.getByTestId("voice-slide")).toHaveText("Slide to cancel");
    await expect(page.getByTestId("voice-lock-hint")).toBeVisible();
    await expect(page.getByTestId("voice-bubble")).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel recording" })).toBeVisible();
    await waitForRecording(page);
    // "Recording" is said once; the time is a timer, not live, so it is not read out every second.
    await expect(page.getByRole("status").filter({ hasText: /^Recording$/ })).toHaveCount(1);
    await expect(page.getByRole("timer")).toHaveAccessibleName(/^Recording, 0:0[1-9]$/);
    await expect(status(page)).not.toHaveAttribute("aria-label");
    await shot(page, "holding", testInfo);
    await page.mouse.up();
    await expect(messages(page)).toHaveCount(3);
    await expect(status(page)).toHaveCount(0);
    const [staged] = await stagedVoice(page);
    expect(staged?.voice).toBe(true);
    expect(staged?.fileName).toMatch(/^voice-\d+\.wav$/);
    expect(staged?.durationSeconds).toBeGreaterThanOrEqual(1);
    expect(staged?.waveformSamples).toHaveLength(36);
    expect(await microphone(page)).toMatchObject({ started: 1, live: 0 });
    await expect(page.getByTestId("composer-text")).toHaveValue("");
  });

  test("a press shorter than the hold records nothing", async ({ page }) => {
    await open(page);
    await pressMic(page);
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(await microphone(page)).toMatchObject({ started: 0 });
    await expect(status(page)).toHaveCount(0);
    await expect(messages(page)).toHaveCount(2);
  });

  test("a slide to the left throws the recording away", async ({ page }) => {
    await open(page);
    const { x, y } = await pressMic(page);
    await waitForRecording(page);
    await page.mouse.move(x - 50, y, { steps: 4 });
    await expect(page.getByTestId("voice-slide")).toBeVisible();
    await page.mouse.move(x - 100, y, { steps: 4 });
    await expect(status(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await microphone(page)).toMatchObject({ started: 1, discarded: 1, live: 0 });
    await expect(messages(page)).toHaveCount(2);
    expect(await stagedVoice(page)).toHaveLength(0);
  });

  test("a slide up locks it: it goes on without the finger, and is sent or thrown away", async ({ page }, testInfo) => {
    await open(page);
    const { x, y } = await pressMic(page);
    await waitForRecording(page);
    await page.mouse.move(x, y - 90, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId("voice-live-wave")).toBeVisible();
    await expect(page.getByTestId("voice-slide")).toHaveCount(0);
    await expect(page.getByTestId("voice-lock-hint")).toHaveCount(0);
    await waitForRecording(page, 2);
    await shot(page, "locked", testInfo);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(messages(page)).toHaveCount(3);
    expect(await stagedVoice(page)).toHaveLength(1);

    await pressMic(page);
    await waitForRecording(page);
    await page.mouse.move(x, y - 90, { steps: 6 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect(status(page)).toHaveCount(0);
    expect(await microphone(page)).toMatchObject({ started: 2, discarded: 1, live: 0 });
    await expect(messages(page)).toHaveCount(3);
  });

  test("the keyboard starts a locked recording", async ({ page }) => {
    await open(page);
    await mic(page).focus();
    await page.keyboard.press("Enter");
    await waitForRecording(page);
    await expect(page.getByTestId("voice-live-wave")).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Cancel recording" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Send" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(messages(page)).toHaveCount(3);
  });

  test("there is no mic while something is written", async ({ page }) => {
    await open(page);
    await page.getByTestId("composer-text").fill("Hello");
    await expect(mic(page)).toHaveCount(0);
    await page.getByTestId("composer-text").fill("");
    await expect(mic(page)).toBeVisible();
  });
});

test.describe("recording on a desktop", () => {
  test.beforeEach(({}, testInfo) => test.skip(!isDesktop(testInfo), "A desktop clicks the mic"));

  test("a click records, Finish puts it in the draft to listen to, and Send sends it", async ({ page }, testInfo) => {
    await open(page);
    await mic(page).click();
    await waitForRecording(page);
    await expect(page.getByTestId("voice-live-wave")).toBeVisible();
    await expect(page.getByTestId("voice-lock-hint")).toHaveCount(0);
    await shot(page, "recording", testInfo);
    await page.getByRole("button", { name: "Finish recording" }).click();
    const draft = page.getByTestId("voice-draft");
    await expect(draft).toBeVisible();
    await expect(page.getByTestId("voice-draft-time")).toHaveText(/^0:0[1-9]$/);
    await expect(messages(page)).toHaveCount(2);
    await shot(page, "draft", testInfo);
    await draft.getByRole("button", { name: "Play audio message" }).click();
    await expect(draft.getByRole("button", { name: "Pause audio message" })).toBeVisible();
    await draft.getByRole("button", { name: "Pause audio message" }).click();
    await page.getByTestId("composer-send").click();
    await expect(messages(page)).toHaveCount(3);
    await expect(draft).toHaveCount(0);
  });

  // #955: as ComposerAudioDraftInput keeps its player, a pause and a press go on from where it was, from the same address.
  test("the draft's voice note resumes after a pause, and its address is given back when it goes", async ({ page }) => {
    await page.addInitScript(() => {
      const { createObjectURL, revokeObjectURL } = URL;
      const urls = { made: [] as string[], revoked: [] as string[] };
      Object.assign(window, { urls });
      URL.createObjectURL = (object) => {
        const url = createObjectURL(object);
        urls.made.push(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        urls.revoked.push(url);
        revokeObjectURL(url);
      };
    });
    const urls = () => page.evaluate(() => (window as unknown as { urls: { made: string[]; revoked: string[] } }).urls);
    await open(page);
    await mic(page).click();
    await waitForRecording(page, 3);
    await page.getByRole("button", { name: "Finish recording" }).click();
    const draft = page.getByTestId("voice-draft");
    const played = draft.getByTestId("voice-wave").locator(".voice-bar-played");
    const before = (await urls()).made.length;

    await draft.getByRole("button", { name: "Play audio message" }).click();
    await expect(played.nth(2)).toBeAttached();
    await draft.getByRole("button", { name: "Pause audio message" }).click();
    const reached = await played.count();
    const made = (await urls()).made.slice(before);
    expect(made).toHaveLength(1);

    await draft.getByRole("button", { name: "Play audio message" }).click();
    await expect(draft.getByRole("button", { name: "Pause audio message" })).toBeVisible();
    // Not from the start: what was played stays played.
    expect(await played.count()).toBeGreaterThanOrEqual(reached);
    expect((await urls()).made.slice(before)).toEqual(made);
    await page.screenshot({ path: `evidence/955/draft-resumed-${test.info().project.name}.png` });

    await page.getByRole("button", { name: "Remove attachment" }).click();
    await expect(draft).toHaveCount(0);
    expect((await urls()).revoked).toContain(made[0]);
  });

  test("a voice note in the draft can be removed", async ({ page }) => {
    await open(page);
    await mic(page).click();
    await waitForRecording(page);
    await page.getByRole("button", { name: "Finish recording" }).click();
    await page.getByRole("button", { name: "Remove attachment" }).click();
    await expect(page.getByTestId("voice-draft")).toHaveCount(0);
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await expect(messages(page)).toHaveCount(2);
  });

  test("a voice message is sent on its own", async ({ page }) => {
    await open(page);
    await page.getByTestId("composer-text").fill("Hello");
    await expect(mic(page)).toBeDisabled();
    await expect(mic(page)).toHaveAccessibleName("A voice message is sent on its own");
  });

  test("the recording can be thrown away", async ({ page }) => {
    await open(page);
    await mic(page).click();
    await waitForRecording(page);
    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect(status(page)).toHaveCount(0);
    expect(await microphone(page)).toMatchObject({ discarded: 1, live: 0 });
  });
});

test.describe("when it cannot record", () => {
  const toast = (page: Page): Locator => page.getByTestId("toast");

  /** Tries to record; on a phone the finger stays down until `then` held. */
  async function attempt(page: Page, testInfo: TestInfo, then: () => Promise<void>) {
    if (isDesktop(testInfo)) {
      await mic(page).click();
      await then();
      return;
    }
    await pressMic(page);
    await then();
    await page.mouse.up();
  }

  test("says that the microphone is needed", async ({ page }, testInfo) => {
    await open(page, "mic=denied");
    await attempt(page, testInfo, () => expect(toast(page)).toContainText("Couldn't record audio"));
    await expect(toast(page)).toContainText("Microphone access is needed to record voice messages.");
    await expect(status(page)).toHaveCount(0);
    await shot(page, "denied", testInfo);
  });

  test("says that it could not start", async ({ page }, testInfo) => {
    await open(page, "mic=broken");
    await attempt(page, testInfo, () => expect(toast(page)).toContainText("Voice recording could not start."));
  });

  test("says where media cannot be sent", async ({ page }, testInfo) => {
    await open(page, "no-media");
    await attempt(page, testInfo, () => expect(toast(page)).toContainText("Media is not available in this group"));
    expect(await microphone(page)).toMatchObject({ started: 0 });
  });
});
