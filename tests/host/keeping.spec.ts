// SPDX-License-Identifier: AGPL-3.0-only
// What leaves the app of a world for its device: a key to the clipboard, a key's file through the save panel or the
// share sheet, and the folder downloads go to. The dev host's device has a clipboard in memory, and panels whose user
// agrees at once. The fake's own tests of these screens are in tests/browser/settings.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

/** The settings' page of the profile's key, with a password for its protected copy. */
async function toKey(page: Page, search: string) {
  await page.goto(`/${search}`);
  await signUp(page, "Mia");
  await toSettings(page);
  await page.getByTestId("settings-advanced").click();
  await page.getByTestId("settings-keys").click();
  await expect(page.getByTestId("page-keys")).toBeVisible();
  await page.getByTestId("password").fill("correct horse battery");
}

test("a computer saves a key's file where its panel says, and copies the key for two minutes", async ({ page, world }) => {
  await toKey(page, world.search);
  await page.getByTestId("save-key-file").click();
  // By its test id: the page has every toast a second time, hidden, for a screen reader.
  await expect(page.getByTestId("toast").filter({ hasText: "Saved as “peoples.chat profile key.txt”." })).toBeVisible();
  await expect(page.getByTestId("password")).toHaveValue("");

  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("show-key-qr").click();
  await expect(page.getByTestId("exported-key")).toContainText("ncryptsec1");
  await page.getByTestId("copy-exported-key").click();
  await expect(page.getByTestId("exported-copied")).toHaveText("Copied. It leaves the clipboard in two minutes.");
});

test("a phone hands a key's file to its share sheet, and copies the key", async ({ page, makeWorld }) => {
  const world = await makeWorld({ phone: "android" });
  await toKey(page, world.search);
  await page.getByTestId("save-key-file").click();
  // The sheet took it: nothing is said, and the password is not kept.
  await expect(page.getByTestId("password")).toHaveValue("");
  await expect(page.getByText(/Saved as/)).toHaveCount(0);
  await expect(page.getByTestId("export-error")).toHaveCount(0);

  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("show-key-qr").click();
  await page.getByTestId("copy-exported-key").click();
  await expect(page.getByTestId("exported-copied")).toHaveText("Copied. It leaves the clipboard in two minutes.");
});

test("a computer's folder panel gives a folder for what is saved", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await toSettings(page);
  await page.getByTestId("settings-desktop").click();
  const folder = page.getByTestId("save-folder");
  await expect(folder).toContainText("Downloads");
  await folder.click();
  await expect(folder).toContainText("Chats");
  await expect(folder).not.toContainText("Downloads");
});
