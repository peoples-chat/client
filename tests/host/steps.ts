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
