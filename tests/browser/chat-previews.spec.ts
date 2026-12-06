// SPDX-License-Identifier: AGPL-3.0-only
// #1060 (design audit P3): the chat list says what a shared location or person is, never the maps link or the key.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const id = (number: number) => number.toString(16).padStart(32, "0");
const chat = (page: Page, number: number) => page.getByTestId(`chat-${id(number)}`);
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1060/${name}-${project.name}.png`, animations: "disabled" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("a shared contact reads Contact with the name, a shared location Location", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/chats/index.html?shared");
  const familien = chat(page, 2);
  const jonas = chat(page, 4);
  await expect(familien.getByTestId("row-preview-text")).toHaveText("Contact: Bo Marsh");
  await expect(familien).toContainText("Mor: Contact: Bo Marsh");
  await expect(familien).not.toContainText("npub");
  await expect(jonas.getByTestId("row-preview-text")).toHaveText("Location");
  await expect(jonas).not.toContainText("google");
  // Each with its kind's icon, as the design's Voice message and Photo rows have theirs.
  await expect(familien.locator(".chat-row-preview svg")).toHaveCount(1);
  await expect(jonas.locator(".chat-row-preview svg")).toHaveCount(1);
  await shot(page, "chat-list", testInfo);
});
