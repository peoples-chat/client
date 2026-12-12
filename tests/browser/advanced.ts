// SPDX-License-Identifier: AGPL-3.0-only
// Where the settings pages are: the home's rows (UI spec U13, #415), and Advanced as the home's last row (#530).
import { expect, type Page } from "@playwright/test";

/** The pages whose rows are on Advanced. */
export const onAdvanced = new Set(["relays", "keys", "signer", "quarantined", "developer"]);

/** Advanced, from the settings list in view. */
export async function openAdvanced(page: Page) {
  await page.getByTestId("settings-advanced").click();
  await expect(page.getByTestId("advanced")).toBeVisible();
}

/** A settings page by its id, from the settings list in view: through Advanced where its row is there. */
export async function openSettingsRow(page: Page, id: string) {
  if (onAdvanced.has(id)) await openAdvanced(page);
  await page.getByTestId(`settings-${id}`).click();
}
