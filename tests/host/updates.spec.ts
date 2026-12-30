// SPDX-License-Identifier: AGPL-3.0-only
// A computer's updater in a world of the dev host (`update` and `updater` in the page's address): the core finds, at
// its own check at launch, the version the address says, downloads it when asked, and says why a build has no updater.
// The fake's own tests of these screens are tests/browser/updates.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { signUp, toSettings } from "./steps.ts";

async function openAbout(page: Page) {
  await toSettings(page);
  await page.getByTestId("settings-help").click();
  await page.getByTestId("help-about").click();
  await expect(page.getByTestId("subpage-about")).toBeVisible();
}

test("a newer version is found at launch, downloaded when asked, and ready to install", async ({ page, makeWorld }) => {
  const world = await makeWorld({ update: "0.2.0" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  // Nobody pressed "Check now": the core checked when it started.
  const band = page.getByTestId("update-band");
  await expect(band).toHaveAttribute("data-band", "available");
  await page.getByTestId("update-band-open").click();
  await expect(page.getByTestId("update-notes")).toBeVisible();
  await page.getByTestId("update-download").click();
  await expect(page.getByTestId("update-progress")).toBeVisible();
  await expect(band).toHaveAttribute("data-band", "ready");
  await expect(page.getByTestId("update-band-restart")).toBeVisible();
});

test("a computer with nothing newer says so when asked", async ({ page, makeWorld }) => {
  const world = await makeWorld({ computer: "windows" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await expect(page.getByTestId("update-band")).toHaveCount(0);
  await openAbout(page);
  await page.getByTestId("about-update-check").click();
  await expect(page.getByTestId("about-update-check")).toBeEnabled();
  await expect(page.getByTestId("update-band")).toHaveCount(0);
});

test("a build whose packages the system updates has no check to ask for", async ({ page, makeWorld }) => {
  const world = await makeWorld({ computer: "linux", updater: "packageManaged" });
  await page.goto(`/${world.search}`);
  await signUp(page, "Mia");
  await openAbout(page);
  await expect(page.getByTestId("about-updates")).toBeVisible();
  await expect(page.getByTestId("about-update-check")).toHaveCount(0);
});
