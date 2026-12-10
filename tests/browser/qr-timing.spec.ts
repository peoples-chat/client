// SPDX-License-Identifier: AGPL-3.0-only
// How long each code takes from the tap to the screen (#465), over the fake back end: the own code, an invite, and the
// codes of a link by code on both devices. Each step is timed in the page: the command sent, the back end's answer, the
// code drawn (the frame after it is in the page). A link's relays are made slow by holding its command, as a relay that
// refuses or does not answer holds the real one; the screen shows where the code will be meanwhile.
// Each time goes to evidence/465/timings/<project> <screen>.json as soon as it is taken, and the screenshots of the waiting
// tile to evidence/465/.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page, test as base, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/465/${name}-${project.name}.png`, animations: "disabled" });

/** Milliseconds from the tap: the command sent and answered, something shown where the code goes, and the code drawn. */
interface Steps {
  sent?: number;
  answered?: number;
  pending?: number;
  code?: number;
}

/** `timings[screen] = steps` keeps the steps of a screen for this project's run. */
const test = base.extend<{ timings: Record<string, Steps> }>({
  timings: async ({}, use, testInfo) => {
    const timings: Record<string, Steps> = {};
    await use(timings);
    mkdirSync("evidence/465/timings", { recursive: true });
    for (const [screen, steps] of Object.entries(timings)) {
      writeFileSync(`evidence/465/timings/${testInfo.project.name} ${screen}.json`, `${JSON.stringify(steps)}\n`);
    }
  },
});

/**
 * Taps `tap` and times the steps until `code` is in the page and drawn. `command` of the fake back end found as
 * `window[fake]` is timed, and held for `slow` milliseconds first.
 */
async function tapToCode(
  page: Page,
  { tap, code, fake, command, slow = 0 }: { tap: string; code: string; fake?: string; command?: string; slow?: number },
): Promise<Steps> {
  return page.evaluate(
    async ({ tap, code, fake, command, slow }) => {
      const steps: Record<string, number> = {};
      let start = 0;
      const since = () => Math.round((performance.now() - start) * 10) / 10;
      if (fake && command) {
        const commands = (window as unknown as Record<string, { commands: Record<string, (...a: unknown[]) => Promise<unknown>> }>)[
          fake
        ]?.commands;
        const original = commands?.[command];
        if (commands && original) {
          commands[command] = async (...args: unknown[]) => {
            steps.sent ??= since();
            if (slow > 0) await new Promise((resolve) => setTimeout(resolve, slow));
            const answer = await original(...args);
            steps.answered ??= since();
            return answer;
          };
        }
      }
      const drawn = new Promise<void>((resolve) => {
        const look = () => {
          if (steps.pending === undefined && document.querySelector('[data-testid="link-code-pending"]')) steps.pending = since();
          if (document.querySelector(code)) {
            steps.code = since();
            resolve();
          } else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      const button = document.querySelector<HTMLElement>(`[data-testid="${tap}"]`);
      if (!button) throw new Error(`no ${tap}`);
      start = performance.now();
      button.click();
      await drawn;
      return steps;
    },
    { tap, code, fake, command, slow },
  );
}

test("the own code", async ({ page, timings }, testInfo) => {
  await page.goto("/tests/browser/profile/index.html?");
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await expect(page.getByTestId("open-share")).toBeVisible();
  timings["own code"] = await tapToCode(page, { tap: "open-share", code: '[data-testid="add-here"] [data-testid="qr-code"]' });
});

test("an invite's code", async ({ page, timings }, testInfo) => {
  await page.goto(`/tests/browser/lock/index.html?${isDesktop(testInfo) ? "computer" : ""}`);
  await page.getByTestId("new-chat").click();
  await expect(page.getByTestId("new-chat-add-here")).toBeVisible();
  timings["invite code"] = await tapToCode(page, {
    tap: "new-chat-add-here",
    code: '[data-testid="add-here"] [data-testid="qr-code"]',
    fake: "backend",
    command: "makeInvite",
  });
});

/** Link a new device, on the old device, past the warning on a phone to its camera. */
async function openOldDevice(page: Page, testInfo: TestInfo) {
  await page.goto(`/tests/browser/devices/index.html?devices${isDesktop(testInfo) ? "" : "&phone"}`);
  await page.evaluate(() =>
    Object.assign((window as unknown as { linkTiming: object }).linkTiming, { scanAfter: 600_000, approveAfter: 600_000 }),
  );
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await page.getByTestId("settings-devices").click();
  await page.getByTestId("add-device").click();
  const sheet = page.getByTestId("code-link-sheet");
  await expect(sheet.getByTestId("link-warning")).toBeVisible();
  if (!isDesktop(testInfo)) {
    await sheet.getByTestId("link-continue").click();
    await expect(sheet.getByTestId("link-show-instead")).toBeVisible();
  }
  return { sheet, tap: isDesktop(testInfo) ? "link-continue" : "link-show-instead" };
}

for (const [name, slow] of [
  ["", 0],
  [", relays 5 s", 5000],
] as const) {
  test(`the old device's code${name}`, async ({ page, timings }, testInfo) => {
    const { tap } = await openOldDevice(page, testInfo);
    const steps = await tapToCode(page, {
      tap,
      code: '[data-testid="link-code"] [data-testid="qr-code"]',
      fake: "fake",
      command: "showSourceLinkCode",
      slow,
    });
    timings[`old device's link code${name}`] = steps;
    // While the relays connect, something stands where the code goes, long before they answer. (The 200 ms of #465 are
    // the unit tests': a browser shared with other test runs takes longer for any frame.)
    if (slow > 0) expect(steps.pending ?? Infinity).toBeLessThan((steps.answered ?? 0) - slow / 2);
  });
}

test("the old device's code while the relays connect", async ({ page }, testInfo) => {
  const { sheet, tap } = await openOldDevice(page, testInfo);
  await page.evaluate(() => Object.assign((window as unknown as { linkTiming: object }).linkTiming, { connectAfter: 600_000 }));
  await sheet.getByTestId(tap).click();
  const pending = sheet.getByTestId("link-code-pending");
  await expect(pending).toBeVisible();
  await expect(pending.getByRole("status")).toHaveText("Connecting…");
  await expect(sheet).toContainText("Scan this with your new device.");
  // As large as the code will be, inside the sheet.
  const box = await pending.boundingBox();
  expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThan(2);
  expect(await page.evaluate(() => [...document.querySelectorAll(".ui-modal-body")].every((it) => it.scrollWidth <= it.clientWidth))).toBe(
    true,
  );
  await shot(page, "old-device-connecting", testInfo);
});

test("the new device's code", async ({ page, timings }, testInfo) => {
  if (isDesktop(testInfo)) {
    // A computer's first screen is the code: timed from the page's start, which includes starting the app.
    await page.addInitScript(() => {
      const seen: Record<string, number> = {};
      Object.assign(window, { seen });
      const look = () => {
        if (seen.pending === undefined && document.querySelector('[data-testid="welcome"] [data-testid="link-code-pending"]')) {
          seen.pending = Math.round(performance.now());
        }
        if (seen.code === undefined && document.querySelector('[data-testid="welcome"] [data-testid="qr-code"]')) {
          seen.code = Math.round(performance.now());
        }
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true });
    });
    await page.goto("/tests/browser/onboarding/setup.html?link");
    await expect(page.getByTestId("welcome").getByTestId("qr-code")).toBeVisible();
    const { pending, code } = await page.evaluate(() => (window as unknown as { seen: Steps }).seen);
    timings["new device's link code, from the page's start"] = { pending, code };
    return;
  }
  for (const [name, slow] of [
    ["", 0],
    [", relays 5 s", 5000],
  ] as const) {
    await page.goto("/tests/browser/onboarding/setup.html?link&phone=ios");
    await page.getByTestId("sign-in").click();
    await expect(page.getByTestId("way-link")).toBeVisible();
    const steps = await tapToCode(page, {
      tap: "way-link",
      code: '[data-testid="link-code"] [data-testid="qr-code"]',
      fake: "fake",
      command: "showLinkCode",
      slow,
    });
    timings[`new device's link code${name}`] = steps;
    if (slow > 0) expect(steps.pending ?? Infinity).toBeLessThan((steps.answered ?? 0) - slow / 2);
  }
});

test("the new device's code while the relays connect", async ({ page }, testInfo) => {
  const desktop = isDesktop(testInfo);
  await page.goto(`/tests/browser/onboarding/setup.html?link${desktop ? "" : "&phone=ios"}`);
  await page.evaluate(() => Object.assign((window as unknown as { linkTiming: object }).linkTiming, { connectAfter: 600_000 }));
  let screen = page.getByTestId("welcome");
  if (desktop) {
    // The first code starts with the page: it waits for the slow relays, unless it came before they were made slow.
    await expect(screen.getByTestId("link-code").or(screen.getByTestId("link-code-pending"))).toBeVisible();
    if (await screen.getByTestId("link-code").isVisible()) {
      await page.evaluate(() =>
        (window as unknown as { fake: { emit: (name: string, payload: unknown) => void } }).fake.emit("codeLinkChanged", {
          state: { type: "idle" },
        }),
      );
    }
  } else {
    await page.getByTestId("sign-in").click();
    await page.getByTestId("way-link").click();
    screen = page.getByTestId("link-this-device");
  }
  const pending = screen.getByTestId("link-code-pending");
  await expect(pending).toBeVisible();
  await expect(pending.getByRole("status")).toHaveText("Connecting…");
  await expect(screen).toContainText("Scan this with your other device.");
  await expect(screen.getByTestId(desktop ? "sign-in" : "link-scan-instead")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await shot(page, "new-device-connecting", testInfo);
});
