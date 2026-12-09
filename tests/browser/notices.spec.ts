// SPDX-License-Identifier: AGPL-3.0-only
// Honey means radio (UI spec U15): the offline band, a warning card and a warning toast are neutral; the radio banner
// stays honey. At both widths, light and dark.
import { expect, type Locator, type Page, test, type TestInfo } from "@playwright/test";

const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/416/${name}-${project.name}.png`, animations: "disabled" });

/** A colour token of the page, as the browser writes a computed colour. */
async function token(page: Page, name: string): Promise<string> {
  const hex = (await page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n), name)).trim();
  expect(hex, name).toMatch(/^#[0-9a-f]{6}$/);
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

const style = (locator: Locator, property: "backgroundColor" | "color") =>
  locator.evaluate((element, p) => getComputedStyle(element)[p], property);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
});

test("the offline band without a radio is neutral, not honey", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/shell/index.html");
  await expect(page.getByTestId("row-Sofie Lund")).toBeVisible();
  await page.context().setOffline(true);
  const band = page.getByTestId("offline-band");
  await expect(band).toHaveText("Waiting for internet connection");
  expect(await style(band, "backgroundColor")).toBe(await token(page, "--color-notice-soft"));
  expect(await style(band, "color")).toBe(await token(page, "--color-notice-text"));
  expect(await style(band, "backgroundColor")).not.toBe(await token(page, "--color-radio-soft"));
  await shot(page, "offline-band", testInfo);
});

test("with a radio the band stays honey", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 11, 4, 21, 44));
  await page.goto("/tests/browser/chats/index.html?radio");
  await expect(page.getByTestId(`chat-${(1).toString(16).padStart(32, "0")}`)).toBeVisible();
  await page.context().setOffline(true);
  const banner = page.getByTestId("radio-banner");
  await expect(banner).toBeVisible({ timeout: 10_000 });
  expect(await style(banner, "backgroundColor")).toBe(await token(page, "--color-radio-soft"));
  await expect(page.getByTestId("offline-band")).toHaveCount(0);
  await shot(page, "radio-banner", testInfo);
});

test("a warning card and a warning toast are neutral", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/gallery/index.html");
  await expect(page.getByTestId("gallery")).toBeVisible();
  const card = page.getByTestId("warning-card");
  await card.scrollIntoViewIfNeeded();
  expect(await style(card, "backgroundColor")).toBe(await token(page, "--color-notice-soft"));
  expect(await style(card.locator("svg").first(), "color")).toBe(await token(page, "--color-notice-text"));
  await shot(page, "warning-card", testInfo);

  await page.getByRole("button", { name: "Warning", exact: true }).click();
  const toast = page.getByTestId("toast");
  await expect(toast).toHaveCount(1);
  const radio = await token(page, "--color-radio-text");
  const tinted = await toast.evaluate((element) =>
    [element, ...element.querySelectorAll("*")].map((node) => {
      const computed = getComputedStyle(node);
      return [computed.color, computed.borderTopColor, computed.backgroundColor];
    }),
  );
  expect(tinted.flat()).not.toContain(radio);
  expect(tinted.flat()).toContain(await token(page, "--color-notice-text"));
  await shot(page, "warning-toast", testInfo);
});
