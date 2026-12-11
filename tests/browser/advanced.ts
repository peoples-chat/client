// SPDX-License-Identifier: AGPL-3.0-only
// Where the settings pages are since UI spec U13 (#415): eight rows on the home, and Advanced as Privacy's last row.
import { expect, type Page } from "@playwright/test";

/** The pages whose rows are on Advanced, behind Privacy. */
export const onAdvanced = new Set(["relays", "keys", "signer", "quarantined", "developer"]);

/** Advanced, from the settings list in view. */
export async function openAdvanced(page: Page) {
  await page.getByTestId("settings-privacy").click();
  await page.getByTestId("settings-advanced").click();
  await expect(page.getByTestId("advanced")).toBeVisible();
}

/** A settings page by its id, from the settings list in view: through Advanced where its row is there. */
export async function openSettingsRow(page: Page, id: string) {
  if (onAdvanced.has(id)) await openAdvanced(page);
  await page.getByTestId(`settings-${id}`).click();
}
