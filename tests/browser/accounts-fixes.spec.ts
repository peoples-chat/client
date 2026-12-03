// SPDX-License-Identifier: AGPL-3.0-only
// The small fixes of the accounts review (#947), at both widths, light and dark: relay addresses as iOS checks them, the
// diagnostics question at the start, text that follows the system's text size, and high contrast (forced colors).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/947/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

const app = (search = "") => `/tests/browser/system-settings/index.html?${search}`;

async function openPage(page: Page, testInfo: TestInfo, id: string, search = "") {
  await page.goto(app(search));
  await page.getByTestId(isDesktop(testInfo) ? "rail-settings" : "open-settings").click();
  await page.getByTestId(`settings-${id}`).click();
  await expect(page.getByTestId(`page-${id}`)).toBeVisible();
}

test.describe("the diagnostics question", () => {
  test("is asked over the chats of a new install, sharing off; Done answers no", async ({ page }, testInfo) => {
    await page.goto(app("diagnostics=ask"));
    const prompt = page.getByTestId("diagnostics-prompt");
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole("heading", { level: 2 })).toHaveText("Help improve peoples.chat");
    await expect(prompt.getByTestId("share-usage")).toHaveAttribute("aria-checked", "false");
    await expect(prompt.getByTestId("diagnostics-done")).toBeEnabled();
    await expect(page.getByTestId("chats")).toBeAttached();
    await fits(page);
    await shot(page, "diagnostics-question", testInfo);

    await prompt.getByTestId("whats-shared").click();
    await expect(prompt.getByRole("heading", { level: 2 })).toHaveText("What’s shared");
    await expect(prompt.getByTestId("diagnostics-done")).toHaveCount(0);
    await fits(page);
    await shot(page, "diagnostics-question-details", testInfo);
    await prompt.getByTestId("sheet-back").click();

    await prompt.getByTestId("diagnostics-done").click();
    await expect(prompt).toHaveCount(0);
    expect(await calls(page, "setUsageDiagnosticsConsent")).toEqual([[false]]);
  });

  test("is answered no by closing it, and a yes stays a yes", async ({ page }) => {
    await page.goto(app("diagnostics=ask"));
    const prompt = page.getByTestId("diagnostics-prompt");
    await expect(prompt.getByTestId("diagnostics-done")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveCount(0);
    expect(await calls(page, "setUsageDiagnosticsConsent")).toEqual([[false]]);

    await page.goto(app("diagnostics=ask"));
    await prompt.getByTestId("share-usage").click();
    await expect(prompt.getByTestId("share-usage")).toHaveAttribute("aria-checked", "true");
    await prompt.getByTestId("diagnostics-done").click();
    await expect(prompt).toHaveCount(0);
    expect(await calls(page, "setUsageDiagnosticsConsent")).toEqual([[true]]);
  });

  test("is not asked of a device that answered", async ({ page }) => {
    await page.goto(app());
    await expect(page.getByTestId("chats")).toBeVisible();
    await expect.poll(async () => (await calls(page, "usageDiagnosticsSettings")).length).toBeGreaterThan(0);
    await expect(page.getByTestId("diagnostics-prompt")).toHaveCount(0);
  });
});

test("Add is offered only for an address iOS takes", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "relays");
  await page.getByTestId("add-relay-inbox").click();
  const sheet = page.getByTestId("add-relay-sheet");
  for (const refused of ["ws://relay.five.example", "wss://localhost", "wss://192.168.1.20", "wss://[::1]"]) {
    await sheet.getByTestId("relay-url").fill(refused);
    await expect(sheet.getByTestId("add-relay")).toBeDisabled();
  }
  await fits(page);
  await shot(page, "relays-insecure-refused", testInfo);
  await sheet.getByTestId("relay-url").fill("wss://relay.five.example");
  await expect(sheet.getByTestId("add-relay")).toBeEnabled();
});

test("text follows the system's text size", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "diagnostics");
  const bodySize = () => page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).fontSize));
  const labelSize = () =>
    page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".ui-row-subtitle") ?? document.body).fontSize));
  expect(await bodySize()).toBe(isDesktop(testInfo) ? 15 : 16);
  const label = await labelSize();
  // The system's text size, as a browser's setting or iOS's Dynamic Type gives the root, larger by a quarter.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "125%";
  });
  expect(await bodySize()).toBe(isDesktop(testInfo) ? 18.75 : 20);
  expect(await labelSize()).toBeCloseTo(label * 1.25, 2);
  await fits(page);
  await shot(page, "text-size-larger", testInfo);
});

test("the welcome title fits the width at the largest text sizes", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/index.html");
  const title = page.locator(".welcome-brand h1");
  await expect(title).toBeVisible();
  // iOS's largest accessibility size is about three times the default.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "300%";
  });
  const { width, right } = await title.evaluate((element) => ({
    width: element.scrollWidth,
    right: element.getBoundingClientRect().right,
  }));
  const viewport = page.viewportSize()?.width ?? 0;
  expect(width).toBeLessThanOrEqual(viewport);
  expect(right).toBeLessThanOrEqual(viewport);
  await shot(page, "welcome-largest-text", testInfo);
});

test("high contrast: on and off, the chosen option and the selected row stay told apart", async ({ page }, testInfo) => {
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await openPage(page, testInfo, "diagnostics");
  const toggle = page.getByTestId("share-usage");
  const colors = () =>
    toggle.evaluate((element) => {
      const style = (selector: string) => getComputedStyle(element.querySelector(selector) ?? element).backgroundColor;
      return { track: style(".ui-switch-track"), knob: style(".ui-switch-knob") };
    });
  const off = await colors();
  expect(off.knob).not.toBe(off.track);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const on = await colors();
  expect(on.knob).not.toBe(on.track);
  expect(on.track).not.toBe(off.track);
  if (isDesktop(testInfo)) {
    // The page that is open, in the list of settings.
    const outline = await page
      .getByTestId("settings-diagnostics")
      .evaluate((row) => getComputedStyle(row).outlineStyle);
    expect(outline).toBe("solid");
  }
  await shot(page, "high-contrast", testInfo);

  await openPage(page, testInfo, "notifications");
  // The preview mode that is chosen keeps its dot.
  const radio = page.locator(".ui-radio.ui-checked").first();
  await expect(radio).toBeVisible();
  const dot = await radio.evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
  expect(dot).not.toBe("rgba(0, 0, 0, 0)");
  await shot(page, "high-contrast-notifications", testInfo);
});
