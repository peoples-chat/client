// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from "@playwright/test";

/**
 * Stops the page's timers, so that a toast stays until `page.clock.runFor` however slow the machine is. Needs
 * `page.clock.install()` before the page is opened.
 */
export async function stopClock(page: Page) {
  // Far ahead: the page's clock went on until now, and it cannot go back.
  await page.clock.pauseAt(Date.now() + 3_600_000);
}
