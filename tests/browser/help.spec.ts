// SPDX-License-Identifier: AGPL-3.0-only
// Help, Report a bug and About & licenses (#946), at both widths, light and dark, over the fake back end.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

declare global {
  interface Window {
    opened: string[];
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/946/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The browser's window.open, as the app uses it: it records the address instead of opening a window.
  await page.addInitScript(() => {
    window.opened = [];
    window.open = () => {
      const location = {
        set href(url: string) {
          window.opened.push(url);
        },
      };
      return { location, opener: null } as unknown as Window;
    };
  });
});

/** Nothing sticks out of the screen or the settings pane. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() => [...document.querySelectorAll(".settings-pane")].every((box) => box.scrollWidth <= box.clientWidth)),
  ).toBe(true);
}

async function openHelp(page: Page, testInfo: TestInfo) {
  await page.goto("/tests/browser/system-settings/index.html");
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-help").click();
  await expect(page.getByTestId("help")).toBeVisible();
}

test("Help, and Report a bug", async ({ page }, testInfo) => {
  await openHelp(page, testInfo);
  await expect(page.getByTestId("help-report-bug")).toContainText("Report a bug");
  await expect(page.getByTestId("help-about")).toContainText("About & licenses");
  await fits(page);
  await shot(page, "help", testInfo);

  await page.getByTestId("help-report-bug").click();
  await expect(page.getByTestId("help-bug-public")).toBeVisible();
  await fits(page);
  await shot(page, "report-bug", testInfo);
  await page.getByTestId("help-bug-open").click();
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual(["https://github.com/peoples-chat/client/issues/new"]);
});

test("About, the licence, the notices and the third-party list", async ({ page }, testInfo) => {
  await openHelp(page, testInfo);
  await page.getByTestId("help-about").click();
  await expect(page.getByTestId("about-version")).toContainText("Version");
  await expect(page.getByTestId("about-source")).toContainText("https://github.com/peoples-chat/client");
  await fits(page);
  await shot(page, "about", testInfo);
  await page.getByTestId("about-source").click();
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual(["https://github.com/peoples-chat/client"]);

  await page.getByTestId("about-license").click();
  await expect(page.getByTestId("about-text")).toContainText("GNU AFFERO GENERAL PUBLIC LICENSE");
  await fits(page);
  await shot(page, "license", testInfo);
  await page.getByTestId("subpage-back").click();

  await page.getByTestId("about-notices").click();
  await expect(page.getByTestId("about-text")).toContainText("SIL Open Font License 1.1");
  await fits(page);
  await shot(page, "notices", testInfo);
  await page.getByTestId("subpage-back").click();

  await page.getByTestId("about-licenses").click();
  await expect(page.getByTestId("license-row").first()).toBeVisible();
  expect(await page.getByTestId("license-row").count()).toBeGreaterThan(100);
  await fits(page);
  await shot(page, "licenses", testInfo);

  await page.getByTestId("license-row").filter({ hasText: /^marmot-app/ }).click();
  await expect(page.getByTestId("package-notice").getByTestId("about-text")).toContainText("MIT");
  await fits(page);
  await shot(page, "license-notice", testInfo);
});

test("a link no browser takes keeps the page and offers Retry", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await openHelp(page, testInfo);
  await page.getByTestId("help-about").click();
  await page.getByTestId("about-source").click();
  const dialog = page.getByTestId("help-open-failed");
  await expect(dialog).toContainText("Couldn’t open the source code");
  await shot(page, "source-failed", testInfo);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("subpage-about")).toBeVisible();
});
