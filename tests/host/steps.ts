// SPDX-License-Identifier: AGPL-3.0-only
// What a test against the dev host does on the way to what it is about.
import { expect, type Page } from "@playwright/test";
import { twoColumnsFrom } from "../../src/shell/layout";

/** From the Welcome to the chat list: keys are made, and the profile is published on the world's relay. */
export async function signUp(page: Page, name: string) {
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill(name);
  await page.getByTestId("continue").click();
  // At a phone's width sign-up has a second step, "Bring your people"; at a computer's it has not.
  const later = page.getByTestId("bring-people-later");
  await expect(page.getByTestId("shell").or(later)).toBeVisible();
  if (await later.isVisible()) await later.click();
  await expect(page.getByTestId("shell")).toBeVisible();
}

/** The settings: the rail's picture at a computer's width, the chat list's picture and "Settings" at a phone's. */
export async function toSettings(page: Page) {
  if ((page.viewportSize()?.width ?? 0) >= twoColumnsFrom) {
    await page.getByTestId("rail-profile").click();
    return;
  }
  await page.getByTestId("chat-list-profile").click();
  await page.getByTestId("switcher-settings").click();
}

/** From the chat list into a new chat with someone of the world, found by their profile ID on its relay. */
export async function startChat(page: Page, person: { name: string; npub: string | null } | undefined) {
  await page.getByTestId("new-chat").click();
  const sheet = page.getByTestId("new-chat-sheet");
  await sheet.getByTestId("people-search").fill(person?.npub ?? "");
  const found = sheet.locator('[data-testid^="person-"]').filter({ hasText: person?.name });
  await expect(found).toBeVisible();
  await found.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("chat-title")).toHaveText(person?.name ?? "");
}
