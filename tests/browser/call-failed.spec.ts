// SPDX-License-Identifier: AGPL-3.0-only
// A call that fails (UI spec U27, board 7.8.4): one plain line, Try again, Voice message and Close, until the user closes
// it. Over the fake back end's `failed` call to Astrid Holm, whose connection fails 1 s after she answers, at both
// widths, light and dark. A call that is not answered is missed, not failed: calls.spec.ts.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/432/${name}-${project.name}.png`, animations: "disabled" });

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // A microphone that gives silence, so that a recording can start without asking.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
});

/** The call to Astrid Holm rings, is answered after 2 s, and its connection fails 1 s later. */
async function failed(page: Page) {
  await page.goto("/tests/browser/calls/index.html?call=failed");
  await page.clock.runFor(100);
  await expect(page.getByTestId("call-voice")).toHaveAttribute("data-phase", "ringingOut");
  await page.clock.runFor(3_000);
  const dialog = page.getByTestId("call-failed");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("a failed call shows one plain line with Try again, Voice message and Close, and does not close by itself", async ({ page }, testInfo) => {
  const dialog = await failed(page);
  await expect(dialog).toHaveAttribute("role", "alertdialog");
  await expect(dialog.getByRole("heading")).toHaveText("Call failed");
  await expect(page.getByTestId("call-failed-message")).toHaveText("The call with Astrid Holm could not connect.");
  await expect(dialog.getByRole("button")).toHaveText(["Try again", "Voice message", "Close"]);
  await expect(page.getByTestId("call-failed-try-again")).toBeFocused();
  // The call screen is gone: the dialog is over the app.
  await expect(page.getByTestId("call-voice")).toHaveCount(0);
  await shot(page, "call-failed", testInfo);
  await page.clock.runFor(30_000);
  await expect(dialog).toBeVisible();
});

test("Close closes it, and so does Escape", async ({ page }) => {
  await failed(page);
  await page.getByTestId("call-failed-close").click();
  await expect(page.getByTestId("call-failed")).toHaveCount(0);
  await expect(page.getByTestId("call-voice")).toHaveCount(0);

  await failed(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("call-failed")).toHaveCount(0);
});

test("a press outside does not close it", async ({ page }) => {
  await failed(page);
  await page.getByTestId("call-failed-scrim").click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId("call-failed")).toBeVisible();
});

test("Try again calls Astrid Holm again", async ({ page }, testInfo) => {
  await failed(page);
  const before = await page.evaluate(() => {
    const { fake } = window as unknown as { fake: { calls(name: string): unknown[][] } };
    return fake.calls("startCall").length;
  });
  await page.getByTestId("call-failed-try-again").click();
  await expect(page.getByTestId("call-failed")).toHaveCount(0);
  const screen = page.getByTestId("call-voice");
  await expect(screen).toHaveAttribute("data-phase", "ringingOut");
  await expect(page.getByTestId("call-name")).toHaveText("Astrid Holm");
  const calls = await page.evaluate(() => {
    const { fake } = window as unknown as { fake: { calls(name: string): unknown[][] } };
    return fake.calls("startCall").map((call) => ({ group: call[1], video: call[2] }));
  });
  expect(calls).toHaveLength(before + 1);
  // A voice call, as the one that failed.
  expect(calls.at(-1)?.video).toBe(false);
  await shot(page, "try-again", testInfo);
});

test("Voice message opens the chat with Astrid Holm, recording", async ({ page }, testInfo) => {
  await failed(page);
  await page.getByTestId("call-failed-voice-message").click();
  await expect(page.getByTestId("call-failed")).toHaveCount(0);
  await expect(page.getByTestId("conversation")).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText("Astrid Holm");
  await page.clock.runFor(500);
  // The recorder is ready: a recording that needs no holding, with Cancel, and Finish on a computer or Send on a phone.
  await expect(page.getByTestId("voice-status")).toBeVisible();
  await expect(page.getByTestId("voice-cancel")).toBeVisible();
  await expect(page.getByTestId(isDesktop(testInfo) ? "voice-finish" : "voice-send")).toBeVisible();
  await shot(page, "voice-message", testInfo);
  // Cancel throws it away, and the chat is as before.
  await page.getByTestId("voice-cancel").click();
  await expect(page.getByTestId("voice-status")).toHaveCount(0);
});
