// SPDX-License-Identifier: AGPL-3.0-only
// The way to the settings: the rail's avatar on a computer; on a phone the chat list's picture, which opens the profiles
// with "Settings" under them (#529).
import type { Page } from "@playwright/test";

export async function toSettings(page: Page, desktop: boolean) {
  if (desktop) {
    await page.getByTestId("rail-profile").click();
    return;
  }
  await page.getByTestId("chat-list-profile").click();
  await page.getByTestId("switcher-settings").click();
}
