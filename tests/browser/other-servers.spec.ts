// SPDX-License-Identifier: AGPL-3.0-only
// Advanced's "Relays and servers" row (U13, #415; before, More settings') and the page's "Other servers" (board 1.8.11,
// #1057), at both widths, light and dark.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openAdvanced } from "./advanced";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1057/${name}-${project.name}.png`, animations: "disabled" });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

async function openMore(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=1${search}`);
  await toSettings(page, isDesktop(testInfo));
  await openAdvanced(page);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Advanced names the row Relays and servers", async ({ page }, testInfo) => {
  await openMore(page, testInfo);
  await expect(page.getByTestId("settings-relays")).toHaveText("Relays and serversThe servers that carry your messages");
  await fits(page);
  await shot(page, "more-settings", testInfo);
});

for (const [name, search] of [
  ["other-servers", ""],
  ["other-servers-push", "&push=wss://relay.us.whitenoise.chat"],
] as const) {
  test(`Relays and servers: ${name}`, async ({ page }, testInfo) => {
    await openMore(page, testInfo, search);
    await page.getByTestId("settings-relays").click();
    const section = page.getByTestId("other-servers");
    await expect(section.getByRole("heading", { name: "Other servers" })).toBeVisible();
    await expect(section.getByTestId("media-server")).toHaveCount(3);
    await expect(section.getByTestId("push-server")).toHaveCount(search === "" ? 0 : 1);
    // Read only: no row is a control.
    await expect(section.getByRole("button")).toHaveCount(0);
    // Every host is shown whole, beside its label.
    for (const host of await section.locator(".ui-row-value").all()) {
      expect(await host.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await section.scrollIntoViewIfNeeded();
    await section.locator("li").last().scrollIntoViewIfNeeded();
    await fits(page);
    await shot(page, name, testInfo);
  });
}
