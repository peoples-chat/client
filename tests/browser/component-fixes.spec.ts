// SPDX-License-Identifier: AGPL-3.0-only
// Small component fixes from the design review (#931): one disappearing-messages picker (the radio group of m-timer), the emoji
// tray's backspace key and pressed Emoji/Stickers buttons (m-stickers), and a recording status that says "Recording" once.
// At both widths, light and dark; the screenshots go to evidence/931.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/931/${name}-${project.name}.png`, animations: "disabled" });

type Person = (typeof fakePeople)[number];
const [, bo, , dani] = fakePeople as [Person, Person, Person, Person];

test.use({ timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.clear());
});

test("the new group's timer is the details editor's radio group, and a tap chooses and closes", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 2, 2, 14, 8));
  await page.goto("/tests/browser/groups/index.html");
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-new-group").click();
  const sheet = page.getByTestId("new-group-sheet");
  await sheet.getByTestId(`person-${dani.accountIdHex}`).click();
  await sheet.getByTestId(`person-${bo.accountIdHex}`).click();
  await page.getByTestId("new-group-next").click();
  await page.getByTestId("group-timer").click();

  const picker = page.getByTestId("timer-picker");
  const group = picker.getByRole("radiogroup", { name: "Disappearing messages" });
  await expect(group.getByRole("radio")).toHaveCount(8);
  await expect(group.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
  // The 24 px ring of m-timer, as in the details editor.
  const ring = await picker.locator(".ui-radio").first().boundingBox();
  expect([ring?.width, ring?.height]).toEqual([24, 24]);
  // The arrows move the choice and keep the picker open.
  await group.getByRole("radio", { name: "Off" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("timer-300")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("timer-300")).toBeFocused();
  await expect(picker).toContainText("Messages are deleted for everyone after the selected time.");
  await shot(page, "timer-picker", testInfo);
  // A tap chooses and closes, as White Noise's RetentionPresetPickerView.
  await page.getByTestId("timer-86400").click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId("group-timer")).toContainText("1 day");
});

test("the emoji tray deletes with a backspace key, and its Emoji and Stickers are pressed buttons", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/emoji/index.html");
  await page.getByTestId("open-chat").click();
  const field = page.getByTestId("composer-text");
  await field.fill("Hi");
  await page.getByTestId("emoji-button").click();
  const tray = page.getByTestId("composer-tray");
  await expect(tray.getByRole("tab")).toHaveCount(0);
  await expect(tray.getByRole("tablist")).toHaveCount(0);
  await expect(tray.getByRole("button", { name: "Emoji", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(tray.getByRole("button", { name: "Stickers", exact: true })).toHaveAttribute("aria-pressed", "false");
  const remove = tray.getByRole("button", { name: "Delete" });
  await expect(remove).toBeVisible();
  // The backspace glyph: a key shape with a cross in it, not the close cross on its own.
  await expect(remove.locator("svg path")).toHaveCount(2);
  await expect(remove.locator("svg path").first()).toHaveAttribute("d", /l-6-7z$/);
  await shot(page, "tray-emoji", testInfo);
  await remove.click();
  await expect(field).toHaveValue("H");

  // Tab reaches the second button; Space switches, as with any pressed button.
  await tray.getByTestId("tray-tab-emoji").focus();
  await page.keyboard.press("Tab");
  await expect(tray.getByTestId("tray-tab-stickers")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(tray.getByTestId("tray-tab-stickers")).toHaveAttribute("aria-pressed", "true");
  await expect(tray.getByTestId("tray-tab-emoji")).toHaveAttribute("aria-pressed", "false");
  await expect(tray.getByTestId("sticker-cell").first()).toBeVisible();
  await shot(page, "tray-stickers", testInfo);
});

test("the recording status says Recording once, and the time is a timer", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/voice/index.html");
  await page.getByTestId("open-chat").click();
  const mic = page.getByTestId("voice-mic");
  await expect(mic).toBeEnabled();
  if (isDesktop(testInfo)) {
    await mic.click();
  } else {
    const box = await mic.boundingBox();
    if (!box) throw new Error("No mic");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  }
  const status = page.getByTestId("voice-status");
  await expect(status).toBeVisible();
  await expect(page.getByTestId("voice-announcement")).toHaveText("Recording");
  await expect(page.getByTestId("voice-announcement")).toHaveAttribute("role", "status");
  const timer = page.getByRole("timer");
  await expect(timer).toHaveAccessibleName(/^Recording, 0:0[1-9]$/);
  // The live region holds only the word; the counting time is outside it.
  await expect(page.getByRole("status").filter({ has: timer })).toHaveCount(0);
  await expect(status).not.toHaveAttribute("role");
  await shot(page, "recording", testInfo);
  if (!isDesktop(testInfo)) await page.mouse.up();
});
