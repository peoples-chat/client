// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: UI spec U28 (#433). White Noise always ends the checks with Open Chats (AccountSetupView.swift);
// here the chats open without a press when nothing needs the person.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const key = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
const address = (search: string) => `/tests/browser/onboarding/setup.html${search}`;
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/433/${name}-${project.name}.png` });

type Gate = { release(): void };
type Harness = { gates: Record<string, Gate>; fake: { hold(command: string): Gate } };

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("every check passes: progress, then the chats without a press", async ({ page }, testInfo) => {
  await page.goto(address("?devices&hold=advanceOnboarding"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("key").fill(key);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Getting ready to chat");
  await expect(page.getByTestId("setup-working")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("check-relays")).toHaveText("Your connectionWaiting");
  await expect(page.getByTestId("account-setup")).not.toContainText(/relay/i);
  await shot(page, "checks-running", testInfo);

  // The chats are held while they open, to show what is drawn meanwhile.
  await page.evaluate(() => {
    const harness = window as unknown as Window & Harness & { entering?: Gate };
    harness.entering = harness.fake.hold("listOnboarding");
    harness.gates.advanceOnboarding?.release();
  });
  await expect(page.getByRole("status")).toContainText("Opening your chats…");
  await expect(page.getByTestId("open-chats")).toHaveAttribute("aria-busy", "true");
  await shot(page, "checks-opening", testInfo);

  await page.evaluate(() => (window as unknown as { entering: Gate }).entering.release());
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("account-setup")).toBeHidden();
  await shot(page, "chats", testInfo);
});

test("a list to fix: the step shows, and the chats wait", async ({ page }, testInfo) => {
  await page.goto(address("?devices&setup=relays"));
  await expect(page.getByTestId("review")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("A little more to do");
  await expect(page.getByTestId("check-relays")).toHaveText("Your connectionFix to continue");
  await expect(page.getByTestId("shell")).toBeHidden();
  await shot(page, "checks-fix", testInfo);
});
