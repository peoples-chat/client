// SPDX-License-Identifier: AGPL-3.0-only
// The app lock, its settings, and opened links.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import type { ScenePhase } from "../../src/backend/backend";
import { fakePeople } from "../../src/backend/fake/fixtures";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/257/${name}-${project.name}.png`, animations: "disabled" });
const goto = (page: Page, query = "") => page.goto(`/tests/browser/lock/index.html?${query}`);

async function fits(page: Page) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([width, height]);
  expect(await page.evaluate(() => [...document.querySelectorAll(".settings-pane, .ui-modal-body")].every((box) => box.scrollWidth <= box.clientWidth))).toBe(true);
}

const scene = (page: Page, phase: ScenePhase, atMs = Date.now()) =>
  page.evaluate(([value, at]) => window.backend.emit("scenePhaseChanged", { change: { phase: value, atMs: at, cover: 1 } }), [phase, atMs] as const);

/** Turns the lock on as if it had been on before the page is opened. */
const locked = (page: Page, grace = 0) =>
  page.addInitScript((seconds) => {
    localStorage.setItem("marmot.appLock.enabled", "true");
    localStorage.setItem("marmot.appLock.gracePeriod", String(seconds));
  }, grace);

/** Whether anything of the app itself is drawn. */
const showsApp = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("body *")].some(
      (element) => !element.closest(".shield") && getComputedStyle(element).visibility === "visible" && element.getClientRects().length > 0,
    ),
  );

async function openPrivacy(page: Page, testInfo: TestInfo, query = "") {
  await goto(page, query);
  await toSettings(page, isDesktop(testInfo));
  await page.getByTestId("settings-privacy").click();
  await expect(page.getByTestId("page-privacy")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a locked app shows nothing but the lock, and the keyboard reaches nothing else", async ({ page }, testInfo) => {
  await locked(page);
  await goto(page, "cancel");
  await expect(page.getByTestId("unlock")).toBeEnabled();
  expect(await showsApp(page)).toBe(false);
  await fits(page);
  await shot(page, "lock", testInfo);
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement?.closest(".shield") !== null || document.activeElement === document.body);
    expect(focused).toBe(true);
  }
  await page.evaluate(() => Object.assign(window.backend.commands, { authenticateOwner: async () => true }));
  await page.getByTestId("unlock").click();
  await expect(page.getByTestId("lock-screen")).toBeHidden();
  expect(await showsApp(page)).toBe(true);
});

test("an open sheet is hidden by the lock, and is as it was after it", async ({ page }, testInfo) => {
  await locked(page, 60);
  await goto(page, `link=${encodeURIComponent(`nostr:${fakePeople[3]?.npub}`)}`);
  await expect(page.getByTestId("profile-name")).toBeVisible();
  await scene(page, "inactive");
  await expect(page.getByTestId("privacy-cover")).toBeVisible();
  expect(await showsApp(page)).toBe(false);
  await shot(page, "cover", testInfo);
  await scene(page, "active");
  await expect(page.getByTestId("profile-name")).toBeVisible();
  await page.evaluate(() => Object.assign(window.backend.commands, { authenticateOwner: async () => false }));
  await scene(page, "background", Date.now() - 61_000);
  await scene(page, "active");
  await expect(page.getByTestId("lock-screen")).toBeVisible();
  expect(await showsApp(page)).toBe(false);
  await page.getByTestId("lock-screen").press("Escape");
  await page.evaluate(() => Object.assign(window.backend.commands, { authenticateOwner: async () => true }));
  await page.getByTestId("unlock").click();
  await expect(page.getByTestId("profile-name")).toBeVisible();
});

test("a sheet that opens while the app is locked is hidden too", async ({ page }) => {
  await locked(page);
  await goto(page, "cancel");
  await expect(page.getByTestId("unlock")).toBeEnabled();
  await page.evaluate(() => {
    const layer = document.createElement("div");
    layer.className = "ui-scrim";
    layer.innerHTML = '<p style="visibility: visible">Somebody’s message</p>';
    document.body.append(layer);
  });
  expect(await showsApp(page)).toBe(false);
});

test("the settings", async ({ page }, testInfo) => {
  await openPrivacy(page, testInfo);
  await expect(page.getByRole("switch", { name: "App lock" })).toBeVisible();
  await fits(page);
  await shot(page, "settings", testInfo);
  await page.getByTestId("app-lock").click();
  await expect(page.getByTestId("auto-lock")).toBeVisible();
  await fits(page);
  await shot(page, "settings-on", testInfo);
  await page.getByTestId("auto-lock").click();
  await expect(page.getByTestId("grace-periods")).toBeVisible();
  await fits(page);
  await shot(page, "settings-auto-lock", testInfo);
  await page.getByRole("radio", { name: "After 15 minutes" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("auto-lock")).toContainText("After 15 minutes");
  for (const id of ["app-lock", "hide-content", "auto-lock"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  await openPrivacy(page, testInfo, "phone=android");
  await expect(page.getByText("Ask for your screen lock to open")).toBeVisible();
  await fits(page);
  await shot(page, "settings-android", testInfo);
});

test("the settings of a phone without a passcode", async ({ page }, testInfo) => {
  await openPrivacy(page, testInfo, "nopasscode");
  await expect(page.getByText("Set an iPhone passcode to lock peoples.chat.")).toBeVisible();
  await expect(page.getByTestId("app-lock")).toBeDisabled();
  await fits(page);
  await shot(page, "settings-no-passcode", testInfo);
});

// #1005: m-privacy (1.8.9) on a phone, d-settings (2.1.8) on a computer: Blocked with its count first, then what applies.
test("the privacy page as the board", async ({ page }, testInfo) => {
  const desktop = isDesktop(testInfo);
  const shot1005 = (name: string) =>
    page.screenshot({ path: `evidence/1005/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openPrivacy(page, testInfo, desktop ? "computer" : "");
  await page.evaluate((ids) => window.backend.setBlockedUsers(ids), [fakePeople[4]?.accountIdHex ?? "", fakePeople[5]?.accountIdHex ?? ""]);
  // Blocked left the home.
  await expect(page.getByTestId("settings-home").getByTestId("settings-blocked")).toHaveCount(0);
  const privacy = page.getByTestId("privacy");
  const blocked = privacy.getByTestId("settings-blocked");
  await expect(blocked).toHaveText("Blocked2");
  const rows = privacy.locator("[data-testid='settings-blocked'], [data-testid='default-timer'], [data-testid='app-lock'], [data-testid='hide-content']");
  if (desktop) {
    // A computer has the app lock but no app switcher (#1056).
    await expect(privacy.getByRole("switch", { name: "App lock" })).toHaveAttribute("aria-checked", "false");
    await expect(rows).toHaveCount(3);
  } else {
    await expect(privacy.getByRole("switch", { name: "App lock" })).toHaveAttribute("aria-checked", "false");
    await expect(privacy.getByRole("switch", { name: "Hide screen in the app switcher" })).toHaveAttribute("aria-checked", "true");
    await expect(rows).toHaveCount(4);
  }
  await expect(rows.first()).toHaveAttribute("data-testid", "settings-blocked");
  expect((await blocked.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await fits(page);
  await shot1005("privacy");

  await blocked.click();
  await expect(page.getByTestId("page-blocked")).toBeVisible();
  await expect(page.getByTestId("blocked-row")).toHaveCount(2);
  await fits(page);
  // The page at rest: no hover or focus left over from the click.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await shot1005("blocked");
  await (desktop ? page.getByTestId("page-back") : page.getByTestId("main").getByTestId("back")).click();
  await expect(page.getByTestId("privacy")).toBeVisible();
});

// #1056 (design audit P12): App security on a computer, as d-settings (2.1.8) draws it, in a wide and a narrow window.
test("App security on a computer", async ({ page }, testInfo) => {
  const shot1056 = (name: string) =>
    page.screenshot({ path: `evidence/1056/${name}-${testInfo.project.name}.png`, animations: "disabled" });
  await openPrivacy(page, testInfo, "computer");
  const privacy = page.getByTestId("privacy");
  await expect(privacy.getByRole("heading", { name: "App security" })).toBeVisible();
  const lock = privacy.getByRole("switch", { name: "App lock" });
  await expect(lock).toBeEnabled();
  await expect(privacy.getByText("Ask for the computer password to open")).toBeVisible();
  const hide = privacy.getByRole("switch", { name: "Hide message text in notifications" });
  await expect(hide).toHaveAttribute("aria-checked", "true");
  await expect(privacy.getByTestId("hide-content")).toHaveCount(0);
  for (const id of ["app-lock", "hide-message-text"]) {
    expect((await privacy.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId("app-lock").scrollIntoViewIfNeeded();
  await fits(page);
  await shot1056("privacy");

  await lock.click();
  await expect(lock).toHaveAttribute("aria-checked", "true");
  // A computer has no Auto-Lock: it locks when the app opens, and when its window comes back from the tray.
  await expect(privacy.getByTestId("auto-lock")).toHaveCount(0);
  await hide.click();
  await expect(hide).toHaveAttribute("aria-checked", "false");
  await page.mouse.move(0, 0);
  await fits(page);
  await shot1056("privacy-on");

  await page.evaluate(() => Object.assign(window.backend.commands, { authenticateOwner: async () => false }));
  await scene(page, "background");
  await scene(page, "active");
  await expect(page.getByTestId("lock-screen")).toBeVisible();
  await expect(page.getByTestId("unlock")).toBeEnabled();
  await fits(page);
  await shot1056("locked");

  // A fresh computer: the lock above stays on, and could still be turned off where it cannot prove the owner.
  await page.evaluate(() => localStorage.clear());
  await openPrivacy(page, testInfo, "computer=windows");
  await page.evaluate(() =>
    Object.assign(window.backend.commands, { lockCapability: async () => ({ available: false, biometry: "none" }) }),
  );
  await scene(page, "active");
  await expect(page.getByText("Set up Windows Hello to lock peoples.chat.")).toBeVisible();
  await expect(page.getByTestId("app-lock")).toBeDisabled();
  await fits(page);
  await shot1056("privacy-windows-no-hello");

  await openPrivacy(page, testInfo, "computer=linux");
  await expect(page.getByTestId("hide-message-text")).toBeVisible();
  await expect(page.getByTestId("app-lock")).toHaveCount(0);
  await fits(page);
  await shot1056("privacy-linux");
});

test("a chat that several other profiles have", async ({ page }, testInfo) => {
  await goto(page, `elsewhere&link=${encodeURIComponent(`marmot://chat/${"ab".repeat(16)}`)}`);
  await expect(page.getByTestId("link-accounts")).toBeVisible();
  await fits(page);
  await shot(page, "link-accounts", testInfo);
});

test("a link that leads nowhere", async ({ page }, testInfo) => {
  await goto(page, `link=${encodeURIComponent(`marmot://chat/${"ab".repeat(16)}`)}`);
  await expect(page.getByTestId("toast")).toContainText("You’re not in this chat on this device.");
  await fits(page);
  await shot(page, "link-not-found", testInfo);
});

test("New chat with the scanner", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "A phone's row");
  await goto(page);
  await page.getByTestId("new-chat").click();
  await expect(page.getByTestId("new-chat-add-here")).toBeVisible();
  await fits(page);
  await shot(page, "new-chat", testInfo);
});
