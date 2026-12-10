// SPDX-License-Identifier: AGPL-3.0-only
// After Create profile at a phone's width, "Bring your people" comes first (#397); a computer opens the list. For the specs
// that sign up on the way to something else.
import { expect, type Page } from "@playwright/test";
import { twoColumnsFrom } from "../../src/shell/layout";

/** Puts "Bring your people" off with "Do this later", where the window is a phone's. */
export async function pastBringPeople(page: Page) {
  if ((page.viewportSize()?.width ?? 0) >= twoColumnsFrom) return;
  await expect(page.getByTestId("bring-people")).toBeVisible();
  await page.getByTestId("bring-people-later").click();
}
