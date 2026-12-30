// SPDX-License-Identifier: AGPL-3.0-only
// #1055: the privacy and chat preferences that need no protocol, at both widths, light and dark. m-privacy (1.8.9):
// "Default timer for new chats" under Messaging. m-storage (1.8.10): Chats with Link previews and "Keep muted chats
// archived", Storage with "Download media automatically", whose page is s-m-download-media's one chooser with the
// per-type levels under it.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { toSettings } from "./shell/toSettings";

declare global {
  interface Window {
    chats: Record<string, string>;
  }
}

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1055/${name}-${project.name}.png`, animations: "disabled" });

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

type Command = Parameters<Window["fake"]["calls"]>[0];
const calls = (page: Page, name: Command) => page.evaluate((command) => window.fake.calls(command), name);

/** Nothing sticks out of the screen, or of the sheet that is open. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll(".ui-modal-body, .settings-pane")].every((box) => box.scrollWidth <= box.clientWidth),
    ),
  ).toBe(true);
}

/** A phone is an iPhone, so that its pages are a phone's; a desktop is a computer. */
const device = (testInfo: TestInfo) => (isDesktop(testInfo) ? "computer" : "phone");

async function openSettings(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/system-settings/index.html?${device(testInfo)}${search}`);
  await toSettings(page, isDesktop(testInfo));
}

async function openStorage(page: Page, testInfo: TestInfo, search = "") {
  await openSettings(page, testInfo, search);
  await page.getByTestId("settings-storage").click();
  await expect(page.getByTestId("page-storage")).toBeVisible();
}

test("Privacy has Messaging with the default timer, and no link previews (m-privacy)", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  await page.getByTestId("settings-privacy").click();
  const privacy = page.getByTestId("privacy");
  const timer = privacy.getByTestId("default-timer");
  await expect(privacy.getByRole("heading", { name: "Messaging" })).toBeVisible();
  await expect(timer).toHaveText(/Default timer for new chats\s*Off/);
  await expect(privacy.getByTestId("link-previews")).toHaveCount(0);
  await fits(page);
  await shot(page, "privacy", testInfo);

  await timer.click();
  const sheet = page.getByTestId("default-timers");
  await expect(sheet.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
  await expect(sheet).toContainText("Chats and groups you start get this timer. You can change it in each chat.");
  await fits(page);
  await shot(page, "default-timer", testInfo);
  await sheet.getByTestId("default-timer-604800").click();
  await expect(sheet).toHaveCount(0);
  await expect(timer).toHaveText(/Default timer for new chats\s*7 days/);
  expect(await calls(page, "setDeviceSettings")).toEqual([[{ defaultTimerSeconds: 604800 }]]);
});

test("Chats and storage: Chats, then Storage with one download chooser (m-storage)", async ({ page }, testInfo) => {
  await openStorage(page, testInfo);
  const chats = page.getByTestId("storage-chats");
  await expect(chats.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(chats.getByTestId("link-previews")).toHaveAttribute("aria-checked", "false");
  await expect(chats.getByTestId("keep-muted-archived")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("heading", { name: "Storage", exact: true })).toBeVisible();
  const row = page.getByTestId("download-media-row");
  await expect(row).toHaveText(/Download media automatically\s*Automatic/);
  // The per-type grid is no longer on the page itself.
  await expect(page.getByTestId("auto-download-image")).toHaveCount(0);
  await fits(page);
  await shot(page, "storage", testInfo);

  await row.click();
  const presets = page.getByTestId("download-presets");
  await expect(presets.getByRole("radio", { name: /Automatic/ })).toHaveAttribute("aria-checked", "true");
  await expect(presets).toContainText("Photos and audio on any connection, videos and files on Wi-Fi");
  // A computer has no mobile data to tell from Wi-Fi.
  await expect(presets.getByTestId("download-preset-wifi")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await expect(page.getByRole("heading", { name: "Choose by type" })).toBeVisible();
  await expect(page.getByTestId("auto-download-video")).toContainText("Wi-Fi only");
  await fits(page);
  await shot(page, "downloads", testInfo);

  await presets.getByTestId("download-preset-never").click();
  for (const type of ["image", "audio", "video", "document"]) {
    await expect(page.getByTestId(`auto-download-${type}`)).toContainText("Never");
  }
  expect((await calls(page, "setMediaAutoDownload")).map((call) => call.slice(1))).toEqual([
    ["image", "never"],
    ["audio", "never"],
    ["video", "never"],
    ["document", "never"],
  ]);

  // One type changed by itself is "By type"; Automatic is White Noise's reset.
  await page.getByTestId("auto-download-image").click();
  await page.getByTestId("auto-download-levels").getByRole("radio", { name: "Wi-Fi and cellular" }).click();
  await page.keyboard.press("Escape");
  await expect(presets.getByRole("radio", { checked: true })).toHaveCount(0);
  await shot(page, "downloads-by-type", testInfo);
  await page.getByTestId("subpage-back").click();
  await expect(page.getByTestId("download-media-row")).toHaveText(/Download media automatically\s*By type/);

  await page.getByTestId("download-media-row").click();
  await presets.getByTestId("download-preset-automatic").click();
  await expect(page.getByTestId("auto-download-video")).toContainText("Wi-Fi only");
  expect(await calls(page, "resetMediaAutoDownload")).toHaveLength(1);
  await page.getByTestId("subpage-back").click();
  await expect(page.getByTestId("download-media-row")).toHaveText(/Download media automatically\s*Automatic/);
});

test("Keep muted chats archived: the chat list archives the muted chats", async ({ page }, testInfo) => {
  await openStorage(page, testInfo);
  const toggle = page.getByTestId("keep-muted-archived");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await calls(page, "setDeviceSettings")).toEqual([[{ keepMutedArchived: true }]]);
  await fits(page);
  await shot(page, "storage-keep-muted-archived", testInfo);

  // The choice is the device's, kept by the core: the chat list applies it.
  if (isDesktop(testInfo)) await page.getByTestId("rail-chats").click();
  else while (!(await page.getByTestId("chats").isVisible())) await page.locator('[data-testid$="back"]:visible').first().click();
  const neighbours = await page.evaluate(() => window.chats.Neighbours ?? "");
  await expect(page.getByTestId("chats")).toBeVisible();
  await expect.poll(() => calls(page, "setGroupArchived")).toEqual([[expect.any(String), neighbours, true]]);
  await expect(page.getByTestId(`chat-${neighbours}`)).toHaveCount(0);
  await page.getByTestId("list-filter-archived").click();
  await expect(page.getByTestId(`chat-${neighbours}`)).toBeVisible();
  await fits(page);
  await shot(page, "archived-muted", testInfo);
});
