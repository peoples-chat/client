// SPDX-License-Identifier: AGPL-3.0-only
// The settings' headers, rows and headings against the design (m-settings, d-settings, m-notifications, m-key-export,
// m-profile), at both widths, light and dark (#930).
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/930/${name}-${project.name}.png`, animations: "disabled" });

async function openSettings(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/settings/index.html?accounts=2${search}`);
  await page.getByTestId(isDesktop(testInfo) ? "rail-profile" : "open-settings").click();
  await expect(page.getByTestId("settings-appearance")).toBeVisible();
}

/** The pages whose rows are under More settings (m-settings-more). */
const underMore = new Set(["notifications", "storage", "relays", "quarantined", "developer"]);

/** A page of the settings; `keys` is the profile's "Profile key" (the revised m-profile). */
async function openPage(page: Page, testInfo: TestInfo, id: string, search = "") {
  await openSettings(page, testInfo, search);
  if (underMore.has(id)) await page.getByTestId("settings-more").click();
  await page.getByTestId(`settings-${id === "keys" ? "profile" : id}`).click();
  if (id === "keys") await page.getByTestId("profile-key").click();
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
  for (const id of ["devices", "appearance", "privacy", "help", "more"]) {
    await expect(page.getByTestId(`settings-${id}`).locator(".ui-row-icon svg")).toHaveAttribute("width", "22");
  }
  await shot(page, "settings-home", testInfo);
});

test("the profile key page has no profile block of its own: it is opened from the profile", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "keys");
  await expect(page.getByTestId("page-keys").getByTestId("account-summary")).toHaveCount(0);
  await shot(page, "settings-account", testInfo);
});

test("a settings page has a hairline under its header, the profile none (m-notifications, m-profile)", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "notifications", "&phone=android&notifications=granted");
  // Beside the list a page has its title in its body, and no header.
  if (!isDesktop(testInfo)) expect(await border(page, ".pane-header")).toBe("1px");
  // On Android, the background connection, with an icon as every row beside it.
  await expect(page.getByTestId("keep-connected")).toBeVisible();
  const icons = page.getByTestId("notifications").locator(".ui-row .ui-row-icon");
  // And the radio switch (#1046), since an Android phone pairs a radio over Bluetooth (#1043).
  await expect(page.getByTestId("radio-in-range")).toBeVisible();
  // And "Notify me about calls" (#1066), in a build that can make calls.
  await expect(page.getByTestId("call-notifications")).toBeVisible();
  await expect(icons).toHaveCount(6);
  await expect(page.getByText("Notify me about messages", { exact: true })).toBeVisible();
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
  await openPage(page, testInfo, "keys");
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

test("the rail's own avatar is the only way to the profile and settings, ringed while they are open", async ({ page }, testInfo) => {
  test.skip(!isDesktop(testInfo), "the rail is a computer's");
  await page.goto("/tests/browser/settings/index.html?accounts=2");
  // The revised d-chats: Chats, Calls, and the avatar; no settings icon.
  await expect(page.getByTestId("rail").getByRole("button")).toHaveCount(3);
  await expect(page.getByTestId("rail-settings")).toHaveCount(0);
  const avatar = page.getByTestId("rail-profile");
  await expect(avatar).toHaveAccessibleName(/^Settings and profile/);
  await expect(avatar).not.toHaveAttribute("aria-current");
  await expect(avatar).toHaveCSS("box-shadow", "none");
  await avatar.click();
  await expect(page.getByTestId("page-profile")).toBeVisible();
  await expect(page.getByTestId("settings-profile")).toHaveAttribute("aria-current", "page");
  await expect(avatar).toHaveAttribute("aria-current", "page");
  await expect(avatar).not.toHaveCSS("box-shadow", "none");
  await shot(page, "rail-profile", testInfo);
  await page.getByTestId("rail-chats").click();
  await expect(avatar).not.toHaveAttribute("aria-current");
});
