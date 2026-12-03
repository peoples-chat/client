// SPDX-License-Identifier: AGPL-3.0-only
// The settings' headers, rows and headings against the design (m-settings, d-settings, m-notifications, m-key-export,
// m-profile), at both widths, light and dark (#930).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/930/${name}-${project.name}.png`, animations: "disabled" });

async function openSettings(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=2${search}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-settings" : "open-settings").click();
  await expect(page.getByTestId("settings-account")).toBeVisible();
}

async function openPage(page: Page, testInfo: TestInfo, id: string, search = "") {
  await openSettings(page, testInfo, search);
  await page.getByTestId(`settings-${id}`).click();
  await expect(page.getByTestId(`page-${id}`)).toBeVisible();
}

const border = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => getComputedStyle(element).borderBottomWidth);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the home: the phone's page header, the computer's smaller profile block, the design's icons", async ({ page }, testInfo) => {
  await openSettings(page, testInfo);
  const summary = page.getByTestId("settings-home").getByTestId("account-summary");
  const avatar = summary.locator(".ui-avatar");
  const name = summary.locator(".account-summary-name");
  if (isDesktop(testInfo)) {
    expect(await avatar.boundingBox()).toMatchObject({ width: 48, height: 48 });
    await expect(name).toHaveCSS("font-size", "16.5px");
    await expect(name).toHaveCSS("font-weight", "700");
  } else {
    expect(await avatar.boundingBox()).toMatchObject({ width: 60, height: 60 });
    // m-settings: a page's 17/600 title after Back, and no hairline.
    const title = page.getByTestId("list").locator(".list-header h1");
    await expect(title).toHaveCSS("font-size", "17px");
    await expect(title).toHaveCSS("font-weight", "600");
    expect(await border(page, ".list-header")).toBe("0px");
  }
  // Every row has its 22 px icon.
  for (const id of ["account", "devices", "storage", "notifications", "relays", "diagnostics", "developer"]) {
    await expect(page.getByTestId(`settings-${id}`).locator(".ui-row-icon svg")).toHaveAttribute("width", "22");
  }
  await shot(page, "settings-home", testInfo);
});

test("the account page shows the profile block once", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "account");
  await expect(page.getByTestId("page-account").getByTestId("account-summary")).toHaveCount(isDesktop(testInfo) ? 0 : 1);
  await shot(page, "settings-account", testInfo);
});

test("a settings page has a hairline under its header, the profile none (m-notifications, m-profile)", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "notifications", "&phone=android&notifications=granted");
  // Beside the list a page has its title in its body, and no header.
  if (!isDesktop(testInfo)) expect(await border(page, ".pane-header")).toBe("1px");
  // On Android, the background connection, with an icon as every row beside it.
  await expect(page.getByTestId("keep-connected")).toBeVisible();
  const icons = page.getByTestId("notifications").locator(".ui-row .ui-row-icon");
  await expect(icons).toHaveCount(4);
  await expect(page.getByText("Local notifications", { exact: true })).toBeVisible();
  await shot(page, "settings-notifications", testInfo);

  await openPage(page, testInfo, "profile");
  if (!isDesktop(testInfo)) expect(await border(page, ".pane-header")).toBe("0px");
});

test("a page inside a page: its title is the page's heading, its sections below it", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "storage");
  await expect(page.getByTestId("page-storage").locator("h3.ui-section-heading").first()).toBeVisible();
  await expect(page.getByTestId("page-storage").locator("h2.ui-section-heading")).toHaveCount(0);
  await page.getByTestId("manage-storage-row").click();
  const subpage = page.getByTestId("subpage-manage");
  await expect(subpage.getByRole("heading", { level: 2, name: "Manage storage" })).toBeFocused();
  await expect(subpage.locator("h3.ui-section-heading").first()).toBeVisible();
  await expect(subpage.locator("h2.ui-section-heading")).toHaveCount(0);
  if (!isDesktop(testInfo)) expect(await border(page, ".subpage-header")).toBe("1px");
  await shot(page, "settings-manage-storage", testInfo);
});

test("the kinds of key copy are m-key-export's rows: an icon tile and a tick", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "account");
  // Opened by the keyboard: the dialog has no ring of its own.
  await page.getByTestId("export-key").focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByTestId("export-sheet");
  await expect(sheet).toBeVisible();
  expect(await page.locator(".ui-modal").evaluate((modal) => getComputedStyle(modal).outlineStyle)).toBe("none");
  const kinds = sheet.getByRole("radio");
  await expect(kinds).toHaveCount(2);
  for (const kind of await kinds.all()) {
    expect(await kind.locator(".ui-avatar").boundingBox()).toMatchObject({ width: 44, height: 44 });
    expect(await kind.locator(".ui-checkbox").boundingBox()).toMatchObject({ width: 26, height: 26 });
  }
  await expect(kinds.nth(0)).toHaveAttribute("aria-checked", "true");
  await expect(kinds.nth(0).locator(".ui-avatar")).toHaveClass(/ui-avatar-green/);
  await expect(kinds.nth(0).locator(".ui-checkbox svg")).toHaveCount(1);
  await expect(kinds.nth(1).locator(".ui-avatar")).toHaveClass(/ui-avatar-neutral/);
  await expect(kinds.nth(1).locator(".ui-checkbox svg")).toHaveCount(0);
  await shot(page, "settings-export-key", testInfo);
  await kinds.nth(1).click();
  await expect(kinds.nth(1).locator(".ui-checkbox svg")).toHaveCount(1);
});

test("the rail's own avatar opens the profile page, Settings the settings", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "the rail is a computer's");
  await page.goto("/tests/browser/settings/index.html?accounts=2");
  await page.getByTestId("rail-profile").click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
  await expect(page.getByTestId("settings-profile")).toHaveAttribute("aria-current", "true");
  await shot(page, "rail-profile", testInfo);
});
