// SPDX-License-Identifier: AGPL-3.0-only
// Chat folders (#918): the chips on the chat list, the Folders page of the settings and the editor, at phone and desktop
// width, light and dark, with the keyboard.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/918/${name}-${project.name}.png` });
const id = (number: number) => number.toString(16).padStart(32, "0");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

const open = (page: Page, query = "") => page.goto(`/tests/browser/chats/index.html?${query}`);
const chats = (page: Page) => page.getByRole("list", { name: "Chats" }).getByRole("listitem");

/** From a settings page back to the chat list: the rail on a desktop, two steps back on a phone. */
async function toChats(page: Page, testInfo: TestInfo) {
  if (isDesktop(testInfo)) return page.getByTestId("rail-chats").click();
  await page.getByTestId("main").getByTestId("back").click();
  await page.getByTestId("list").getByTestId("back").click();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
});

test("the chips choose a folder, by pointer and by keyboard", async ({ page }, testInfo) => {
  await open(page);
  const unread = page.getByTestId("folder-chip-system:unread");
  await expect(unread).toHaveAccessibleName("Unread, 3 chats");
  await expect(page.getByTestId("folder-chip-system:chats")).toHaveAttribute("aria-pressed", "true");
  await fits(page);
  await shot(page, "chips", testInfo);

  await unread.focus();
  await page.keyboard.press("Enter");
  await expect(unread).toHaveAttribute("aria-pressed", "true");
  await expect(chats(page)).toHaveCount(3);
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("folder-chip-system:archived")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(chats(page)).toHaveCount(1);
  await shot(page, "chip-archived", testInfo);
});

test("the Folders page, its menu, and deleting and restoring", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("manage-folders").click();
  const folders = page.getByTestId("folders");
  await expect(folders.getByTestId("folder-open-system:chats")).toContainText("8 chats");
  await fits(page);
  await shot(page, "folders", testInfo);

  await folders.getByRole("button", { name: "Actions for Unread" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Edit Folder", "Move Up", "Move Down", "Delete"]);
  await shot(page, "folders-menu", testInfo);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByTestId("folder-delete-dialog")).toContainText("Delete “Unread”?");
  await shot(page, "folders-delete", testInfo);
  await page.getByTestId("confirm").click();
  await expect(folders.getByTestId("folder-row-system:unread")).toHaveCount(0);
  await expect(folders.getByTestId("folder-restore")).toBeEnabled();
  await folders.getByTestId("folder-restore").click();
  await expect(folders.getByRole("listitem").last()).toHaveAttribute("data-testid", "folder-row-system:unread");

  for (const kind of ["chats", "archived", "groups", "unread"]) {
    await folders.getByRole("button", { name: `Actions for ${kind[0]?.toUpperCase()}${kind.slice(1)}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByTestId("confirm").click();
  }
  await expect(folders.getByTestId("folders-empty")).toContainText("No folders");
  await fits(page);
  await shot(page, "folders-empty", testInfo);
});

test("a new folder, its rules, chosen chats and preview", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("manage-folders").click();
  await page.getByTestId("folder-new").click();
  const editor = page.getByTestId("folder-editor");
  await expect(editor.getByRole("heading", { level: 2 })).toHaveText("New Folder");
  await expect(editor.getByTestId("folder-save")).toBeDisabled();
  await fits(page);
  await shot(page, "editor-new", testInfo);

  await editor.getByLabel("Folder name").fill("Close ones");
  await editor.getByRole("switch", { name: "Direct chats only" }).click();
  await editor.getByRole("switch", { name: "Unread only" }).click();
  await expect(editor.getByTestId("folder-preview")).toContainText("1 chat");
  await editor.getByTestId("folder-included-chats").click();
  const picker = page.getByTestId("folder-chat-picker");
  await picker.getByTestId(`folder-choice-${id(2)}`).click();
  await expect(picker.getByTestId(`folder-choice-${id(2)}`)).toHaveAttribute("aria-checked", "true");
  await shot(page, "editor-included-chats", testInfo);
  await picker.getByTestId("folder-picker-done").click();
  await expect(editor.getByTestId("folder-preview")).toContainText("2 chats");
  await editor.getByTestId("folder-preview").click();
  await expect(page.getByTestId("folder-preview-sheet").getByTestId(`folder-preview-${id(7)}`)).toContainText("Mikkel");
  await shot(page, "editor-preview", testInfo);
  await page.keyboard.press("Escape");
  await editor.getByTestId("folder-add-description").click();
  await expect(editor.getByLabel("Description")).toBeFocused();
  await page.keyboard.type("People I answer first");
  await shot(page, "editor-filled", testInfo);
  await editor.getByTestId("folder-save").click();

  const row = page.getByTestId("folders").getByRole("listitem").last();
  await expect(row).toContainText("Close ones");
  await expect(row).toContainText("2 chats · People I answer first");
  await toChats(page, testInfo);
  await page.getByRole("button", { name: /^Close ones/ }).click();
  await expect(chats(page)).toHaveCount(2);
  await shot(page, "chip-custom", testInfo);
});

test("going back from a changed new folder asks first", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("manage-folders").click();
  await page.getByTestId("folder-new").click();
  await page.getByTestId("folder-editor").getByLabel("Folder name").fill("Draft");
  await page.getByTestId("subpage-back").click();
  await expect(page.getByTestId("folder-discard-dialog")).toContainText("Discard changes?");
  await shot(page, "editor-discard", testInfo);
  await page.getByRole("button", { name: "Discard Changes" }).click();
  await expect(page.getByTestId("folders").getByRole("listitem")).toHaveCount(4);
});

test("an existing folder: saved as it is edited, and the name it needs", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("manage-folders").click();
  await page.getByTestId("folder-open-system:groups").click();
  const editor = page.getByTestId("folder-editor");
  await expect(editor.getByRole("heading", { level: 2 })).toHaveText("Edit Folder");
  await editor.getByLabel("Folder name").fill("");
  await expect(editor).toContainText("Enter a folder name. The last saved name is kept.");
  await fits(page);
  await shot(page, "editor-existing-error", testInfo);
  await editor.getByLabel("Folder name").fill("Clubs");
  await editor.getByRole("switch", { name: "Show when empty" }).click();
  await page.getByTestId("subpage-back").click();
  await expect(page.getByTestId("folder-open-system:groups")).toContainText("Clubs");
});

test("an empty folder kept on the list says so", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("manage-folders").click();
  await page.getByTestId("folder-new").click();
  const editor = page.getByTestId("folder-editor");
  await editor.getByLabel("Folder name").fill("Quiet");
  await editor.getByLabel("Keyword").fill("nobody has this");
  await editor.getByRole("switch", { name: "Show when empty" }).click();
  await editor.getByTestId("folder-save").click();
  await expect(page.getByTestId("folders")).toBeVisible();
  await toChats(page, testInfo);
  await page.getByRole("button", { name: "Quiet" }).click();
  await expect(page.getByTestId("folder-empty")).toContainText("No chats in this folder");
  await fits(page);
  await shot(page, "chip-empty-folder", testInfo);
});

test("the page loading and failed", async ({ page }, testInfo) => {
  for (const [name, query] of [["loading", "hold=activateAccountScope"], ["failed", "refuse=activateAccountScope"]] as const) {
    await open(page, query);
    await page.getByTestId(isDesktop(testInfo) ? "rail-settings" : "open-settings").click();
    await page.getByTestId("settings-folders").click();
    await expect(page.getByTestId("page-folders").getByTestId(name === "loading" ? "loading-state" : "error-state")).toBeVisible();
    await shot(page, `folders-${name}`, testInfo);
  }
});
