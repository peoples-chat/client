// SPDX-License-Identifier: AGPL-3.0-only
// Calls off by default (#508): until "Calls (experimental)" in Developer tools is on, no call buttons in a chat's header
// or details, and the Calls section says why in place of the log, with a button to Developer tools. On, as before.
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";

test.use({ timezoneId: "Europe/Copenhagen", locale: "en-GB" });

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/508/${name}-${project.name}.png`, animations: "disabled" });
const isPhone = (testInfo: TestInfo) => testInfo.project.name.startsWith("phone");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
});

async function openChat(page: Page, title: string) {
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).first().click();
  await expect(page.getByTestId("chat-title")).toHaveText(title);
}

const openCalls = (page: Page, testInfo: TestInfo) =>
  page.getByTestId(isPhone(testInfo) ? "tab-calls" : "rail-calls").click();

test("off by default: no call buttons in a chat's header or its details", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/calls/index.html");
  await openChat(page, "Astrid Holm");
  await expect(page.getByTestId("composer-text")).toBeVisible();
  for (const id of ["chat-call-video", "chat-call-voice", "chat-call-group"]) await expect(page.getByTestId(id)).toHaveCount(0);
  await fits(page);
  await shot(page, "chat-off", testInfo);

  await page.goto("/");
  await page.getByText("Weekend trip").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Weekend trip");
  await expect(page.getByTestId("chat-call-group")).toHaveCount(0);
  await page.getByTestId("open-group-details").click();
  await expect(page.getByTestId("group-details-mute")).toBeVisible();
  for (const id of ["chat-details-voice", "chat-details-video"]) await expect(page.getByTestId(id)).toHaveCount(0);
  await shot(page, "group-details-off", testInfo);
});

test("off: the Calls section says why, without New call, and its button opens Developer tools, where calls go on", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/calls/index.html?calllog");
  await openCalls(page, testInfo);
  const off = page.getByTestId("calls-off");
  await expect(off.getByRole("heading")).toHaveText("Calls are off for now");
  await expect(off).toContainText("Calls are still being tested. You can turn them on in Developer tools.");
  await expect(page.getByTestId("call-log")).toHaveCount(0);
  await expect(page.getByTestId("new-call")).toHaveCount(0);
  await expect(page.getByTestId("call-details")).toHaveCount(0);
  await fits(page);
  await shot(page, "calls-off", testInfo);

  await off.getByTestId("calls-off-open-developer").click();
  await expect(page.getByTestId("developer")).toBeVisible();
  const toggle = page.getByTestId("calls-experimental");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await fits(page);
  await shot(page, "developer-off", testInfo);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  // The core keeps the choice, and the web view nothing of it.
  expect(await page.evaluate(() => localStorage.getItem("calls.enabled"))).toBeNull();
  await shot(page, "developer-on", testInfo);

  // Back to Calls: the log and New call.
  if (isPhone(testInfo)) {
    // Back from Developer tools to Advanced, then to the settings home, where Advanced is the last row (#530), then to
    // the section the user was in.
    const backOnce = () => page.locator('[data-testid="back"]:visible').first().click();
    await backOnce();
    await expect(page.getByTestId("advanced")).toBeVisible();
    await backOnce();
    await expect(page.getByTestId("settings-home")).toBeVisible();
    await expect(page.getByTestId("settings-advanced")).toBeVisible();
    for (let step = 0; step < 2 && !(await page.getByTestId("tab-calls").isVisible()); step++) await backOnce();
  } else {
    // Back above the title leads to Advanced, the home's row in view.
    await page.getByTestId("page-back").click();
    await expect(page.getByTestId("advanced")).toBeVisible();
    await expect(page.getByTestId("settings-advanced")).toHaveAttribute("aria-current", "true");
  }
  await openCalls(page, testInfo);
  await expect(page.getByTestId("call-log")).toBeVisible();
  await expect(page.getByTestId("calls-off")).toHaveCount(0);
  await expect(page.getByTestId("new-call")).toBeVisible();
  await shot(page, "calls-on", testInfo);
});

test("on, as kept on the device: the header's buttons are back", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.goto("/tests/browser/calls/index.html");
  await openChat(page, "Astrid Holm");
  await expect(page.getByTestId("chat-call-video")).toBeVisible();
  await expect(page.getByTestId("chat-call-voice")).toBeVisible();
  await shot(page, "chat-on", testInfo);
});

test("off: a call from someone still rings and can be answered", async ({ page }) => {
  await page.goto("/tests/browser/calls/index.html?call=incoming");
  // The fake plays the call once the account follows its calls, after a moment.
  await page.clock.runFor(100);
  await expect(page.getByTestId("call-incoming")).toBeVisible();
  await page.getByTestId("call-accept").click();
  await expect(page.getByTestId("call-voice")).toBeVisible();
});
