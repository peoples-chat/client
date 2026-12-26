// SPDX-License-Identifier: AGPL-3.0-only
// #1053: the chat colour and the text size of m-appearance, without Density, and the theme named after the device.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { face } from "./face";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1053/${name}-${project.name}.png` });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function openAppearance(page: Page, testInfo: TestInfo) {
  // On a phone the fake back end is an iPhone, so the theme is "Same as the phone".
  await page.goto(`/tests/browser/settings/index.html${isDesktop(testInfo) ? "" : "?phone=ios"}`);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-appearance").click();
  await expect(page.getByTestId("page-appearance")).toBeVisible();
}

const rootFontSize = (page: Page) =>
  page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).fontSize));

test("the theme is named after the device, and Density is gone", async ({ page }, testInfo) => {
  await openAppearance(page, testInfo);
  const system = isDesktop(testInfo) ? "Same as the computer" : "Same as the phone";
  await expect(page.getByTestId("theme").getByRole("radio")).toHaveText([system, "Light", "Dark"]);
  await expect(page.getByRole("radio", { name: system })).toBeChecked();
  await expect(page.getByText("Density")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Compact" })).toHaveCount(0);
  await shot(page, "appearance", testInfo);
});

test("a chat colour colours the own bubbles, and is remembered", async ({ page }, testInfo) => {
  await openAppearance(page, testInfo);
  const swatches = page.getByTestId("chat-colour").getByRole("button");
  await expect(swatches).toHaveCount(5);
  await expect(page.getByRole("button", { name: "Default chat colour" })).toHaveAttribute("aria-pressed", "true");
  for (const swatch of await swatches.all()) {
    const box = await swatch.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole("button", { name: "Petrol chat colour" }).click();
  await expect(page.getByRole("button", { name: "Petrol chat colour" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Default chat colour" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("html")).toHaveAttribute("data-chat-colour", "petrol");
  expect(await page.evaluate(() => localStorage.getItem("appearance.chat-colour"))).toBe("petrol");
  await shot(page, "appearance-petrol", testInfo);

  // In a chat: the own bubble is Honey, with its dark text; a received one keeps its colour.
  await page.evaluate(() => localStorage.setItem("appearance.chat-colour", "honey"));
  await page.goto("/tests/browser/messages/index.html?set=states");
  await page.getByTestId("open-chat").click();
  const own = page.locator(".message-own .message-bubble:not(.message-bubble-radio):not(.message-bubble-waiting)").first();
  expect(await face(own)).toBe("rgb(242, 207, 42)");
  await expect(own).toHaveCSS("color", "rgb(35, 26, 27)");
  await own.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot(page, "chat-honey", testInfo);
});

test("the text size scales every text, on top of the system's size", async ({ page }, testInfo) => {
  await openAppearance(page, testInfo);
  const slider = page.getByTestId("text-size");
  await expect(slider).toHaveValue("3");
  await expect(slider).toHaveAttribute("aria-valuetext", "Default");
  const normal = await rootFontSize(page);
  expect(normal).toBe(isDesktop(testInfo) ? 15 : 16);

  await slider.fill("5");
  await expect(slider).toHaveAttribute("aria-valuetext", "Largest");
  await expect.poll(() => rootFontSize(page)).toBeCloseTo(normal * 1.3, 1);
  await shot(page, "appearance-largest", testInfo);

  await slider.focus();
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "Smallest");
  await expect.poll(() => rootFontSize(page)).toBeCloseTo(normal * 0.85, 1);
  expect(await page.evaluate(() => localStorage.getItem("appearance.text-size"))).toBe("1");

  // The system's own text size (here the browser's root size) still applies: the step multiplies it.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
  });
  await expect.poll(() => rootFontSize(page)).toBeCloseTo(normal * 1.25 * 0.85, 1);

  // A large size in a chat: the messages grow, and nothing is wider than the screen.
  await page.evaluate(() => localStorage.setItem("appearance.text-size", "5"));
  await page.goto("/tests/browser/messages/index.html?set=markdown");
  await page.getByTestId("open-chat").click();
  const message = page.locator(".message-bubble").first();
  await expect(message).toHaveCSS("font-size", `${(isDesktop(testInfo) ? 15 : 16) * 1.3}px`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  await shot(page, "chat-largest", testInfo);
});
