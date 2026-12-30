// SPDX-License-Identifier: AGPL-3.0-only
// The device of a world: what the page's address says, read by the dev host (docs/core-split/dev-host.md, "The
// platform"). The page shows a computer's things on a computer and not on a phone, at either width.
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

test("a world is a Mac at first: the settings have Desktop, with the user's Downloads", async ({ page, world }) => {
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await toSettings(page);
  await page.getByTestId("settings-desktop").click();
  await expect(page.getByTestId("desktop-settings")).toBeVisible();
  for (const id of ["launch-at-login", "close-to-tray", "start-in-tray", "always-ask"]) {
    await expect(page.getByTestId(id)).toHaveAttribute("aria-checked", "false");
  }
  await expect(page.getByTestId("save-folder")).toContainText("Downloads");
  // The core keeps the choice, not the page: it is there when the page is loaded again.
  await page.getByTestId("close-to-tray").click();
  await expect(page.getByTestId("close-to-tray")).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await toSettings(page);
  await page.getByTestId("settings-desktop").click();
  await expect(page.getByTestId("close-to-tray")).toHaveAttribute("aria-checked", "true");
});

for (const phone of ["", "android"]) {
  test(`a world with phone=${phone} is a phone: the settings have no Desktop`, async ({ page, makeWorld }) => {
    const world = await makeWorld({ phone });
    await page.goto(`/${world.search}`);
    await signUp(page, "Mia");
    await toSettings(page);
    await expect(page.getByTestId("settings-advanced")).toBeVisible();
    await expect(page.getByTestId("settings-desktop")).toHaveCount(0);
  });
}

test("an address with an option the dev host does not have gets no world", async ({ makeWorld }) => {
  await expect(makeWorld({ phone: "", teleport: "on" })).rejects.toThrow('the dev host has no option \\"teleport\\"');
});
