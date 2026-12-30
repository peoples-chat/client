// SPDX-License-Identifier: AGPL-3.0-only
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./either";
import { openAdvanced, openSettingsRow } from "./advanced";
import { stopClock } from "./clock";
import { toSettings } from "./shell/toSettings";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/247/${name}-${project.name}.png` });
const shot942 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/942/${name}-${project.name}.png` });
const shot1052 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1052/${name}-${project.name}.png` });

/** #1052: the public and private key are behind "More options" (5.1.n). */
async function moreOptions(page: Page) {
  await page.getByTestId("key-more-options").click();
  await expect(page.getByTestId("key-more")).toBeVisible();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
}

async function openSettings(page: Page, testInfo: TestInfo, search = "") {
  await page.goto(`/tests/browser/settings/index.html${search}`);
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("settings-appearance")).toBeVisible();
}

/** A page of the settings; `keys` is Advanced's "Profile key and ID", and Advanced is the home's last row (#530). */
async function openPage(page: Page, testInfo: TestInfo, id: "profile" | "keys" | "advanced" | "appearance", search = "") {
  await openSettings(page, testInfo, search);
  if (id === "advanced") await openAdvanced(page);
  else await openSettingsRow(page, id);
  await expect(page.getByTestId(`page-${id}`)).toBeVisible();
}

/** Advanced's "Other profiles", from the home. */
async function otherProfiles(page: Page) {
  await openAdvanced(page);
  await page.getByTestId("other-profiles").click();
}

/** Before another page is opened: the phone's stack has left the history, and nothing is remembered. */
async function startOver(page: Page) {
  await expect.poll(() => page.evaluate(() => history.state?.depth ?? 0)).toBe(0);
  await page.evaluate(() => localStorage.clear());
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("home with one, two, and many profiles", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  for (const count of [1, 2, 3, 5]) {
    await openSettings(page, testInfo, `?accounts=${count}`);
    await expect(page.getByTestId("settings-invite")).toBeVisible();
    await fits(page);
    await shot(page, `home-${count}`, testInfo);
  }
  // Every row can be pressed with a thumb.
  for (const id of ["settings-profile", "settings-invite", "settings-appearance", "settings-help"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  expect(errors).toEqual([]);
});

test("home before the app has accounts", async ({ page }, testInfo) => {
  await page.goto("/");
  await toSettings(page, isDesktop(testInfo));
  await expect(page.getByTestId("version")).toBeVisible();
  await fits(page);
  await shot(page, "home-no-accounts", testInfo);
});

test("with the keyboard", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "keys");
  await page.getByTestId("password").fill("correct horse battery");
  for (const id of ["save-key-file", "show-key-qr", "key-more-options"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("key-more-options")).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("copy-private-key").focus();
  for (const id of ["show-private-key"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await openPage(page, testInfo, "advanced");
  await page.getByTestId("settings-relays").focus();
  for (const id of [
    "settings-keys",
    "other-profiles",
    "settings-quarantined",
    "settings-developer",
    "delete-profile",
    "erase-app-data",
  ]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await openPage(page, testInfo, "profile");
  await page.getByTestId("sign-out").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("leave-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sign-out")).toBeFocused();
});

test("switching", async ({ page }, testInfo) => {
  await openSettings(page, testInfo, "?accounts=5&unread");
  await otherProfiles(page);
  await expect(page.getByTestId("switcher")).toBeVisible();
  await expect(page.getByTestId("switcher").getByText("99+")).toBeVisible();
  await expect(page.getByLabel("Unread count unavailable")).toBeVisible();
  await fits(page);
  await shot(page, "switcher", testInfo);
  await page.getByTestId("switcher").getByRole("button", { name: /Sofie Lund/ }).click();
  await expect(page.getByTestId("switcher")).toBeHidden();
  // The chosen profile's chats open (#518).
  await expect(page.getByTestId("shell")).toHaveAttribute("data-section", "chats");
  await expect(page.getByTestId("list").getByTestId("chats")).toBeVisible();

  await page.clock.install();
  await openSettings(page, testInfo, "?accounts=2&fail=activateAccountScope:AccountUnlinked");
  await otherProfiles(page);
  await stopClock(page);
  await page.getByRole("dialog").getByRole("button", { name: /Astrid Holm/ }).click();
  await expect(page.getByTestId("toast")).toContainText("Couldn’t switch profile");
  await shot(page, "switch-failed", testInfo);
});

test("adding a profile", async ({ page }, testInfo) => {
  await openSettings(page, testInfo, "?accounts=1");
  await otherProfiles(page);
  await expect(page.getByTestId("create-account")).toBeInViewport();
  await fits(page);
  await shot(page, "add-profile", testInfo);
});

test("account", async ({ page }, testInfo) => {
  // Erase is the last row of Advanced (U13), the home's last row (#530).
  await openPage(page, testInfo, "advanced");
  await page.getByTestId("erase-app-data").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("erase-app-data")).toContainText("permanently removes all peoples.chat data");
  await shot(page, "account-end", testInfo);
  await shot942(page, "account-end", testInfo);

  await openPage(page, testInfo, "keys");
  await fits(page);
  await moreOptions(page);
  await shot(page, "account", testInfo);
  await page.getByTestId("show-private-key").click();
  await expect(page.getByTestId("cancel")).toBeFocused();
  await shot(page, "key-consent", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("private-key")).toContainText("nsec1");
  await fits(page);
  await shot(page, "key-shown", testInfo);

  await openPage(page, testInfo, "keys", "?readonly");
  await expect(page.getByTestId("cannot-export")).toBeVisible();
  await shot(page, "account-read-only", testInfo);
  // Erasing removes every account on this device only, so a read-only one does not stand in its way (#942).
  await openPage(page, testInfo, "advanced","?readonly");
  await expect(page.getByTestId("erase-app-data")).toBeEnabled();
  await page.getByTestId("erase-app-data").scrollIntoViewIfNeeded();
  await shot(page, "account-read-only-end", testInfo);
  await shot942(page, "account-read-only-end", testInfo);

  await openPage(page, testInfo, "keys", "?fail=revealNsec:KeystoreUnavailable");
  await moreOptions(page);
  await page.getByTestId("copy-private-key").click();
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("key-error")).toBeVisible();
  await shot(page, "key-failed", testInfo);

  await openPage(page, testInfo, "keys", "?hold=revealNsec");
  await moreOptions(page);
  await page.getByTestId("show-private-key").click();
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("show-private-key")).toHaveAttribute("aria-busy", "true");
  await shot(page, "key-loading", testInfo);
});

const shot976 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/976/${name}-${project.name}.png` });

test("exporting the key", async ({ page }, testInfo) => {
  // "Profile key" opens the export itself (5.1.l), the keys folded under "More options" (5.1.n).
  await openPage(page, testInfo, "keys");
  await fits(page);
  await expect(page.getByTestId("save-key-file")).toBeDisabled();
  await expect(page.getByTestId("key-more-options")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("public-key")).toHaveCount(0);
  await shot976(page, "export", testInfo);
  await shot1052(page, "profile-key", testInfo);
  await moreOptions(page);
  await page.getByTestId("private-key-hint").scrollIntoViewIfNeeded();
  await fits(page);
  await shot1052(page, "profile-key-more", testInfo);
  await page.getByTestId("key-more-options").click();
  await expect(page.getByTestId("key-more")).toHaveCount(0);
  await page.getByTestId("password").fill("short");
  await expect(page.getByTestId("show-key-qr")).toBeDisabled();
  await shot976(page, "export-short", testInfo);
  await page.getByTestId("password").fill("correct horse battery");
  await expect(page.getByTestId("save-key-file")).toBeEnabled();
  await shot976(page, "export-ready", testInfo);

  // A computer saves where its panel says, and says so; the password is not kept.
  await page.getByTestId("save-key-file").click();
  await expect(page.getByText("Saved as “peoples.chat profile key.txt”.")).toBeVisible();
  await expect(page.getByTestId("password")).toHaveValue("");
  await shot976(page, "saved", testInfo);

  await openPage(page, testInfo, "keys");
  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("show-key-qr").click();
  await expect(page.getByTestId("exported-key")).toContainText("ncryptsec1");
  const code = page.getByTestId("key-qr").getByRole("img");
  await expect(code).toBeVisible();
  // Room for a camera: at least two points a module.
  expect((await code.boundingBox())?.width).toBeGreaterThanOrEqual(2 * 61);
  await fits(page);
  await shot976(page, "qr", testInfo);
  await page.getByTestId("copy-exported-key").click();
  await expect(page.getByTestId("exported-copied")).toHaveText("Copied. It leaves the clipboard in two minutes.");
  await shot976(page, "qr-copied", testInfo);
  await page.keyboard.press("Escape");
  // The password went with the copy, and with it the button that opened it: the field takes the focus.
  await expect(page.getByTestId("password")).toBeFocused();
  await expect(page.getByText(/ncryptsec1/)).toHaveCount(0);

  await openPage(page, testInfo, "keys", "?fail=exportEncryptedSecretKey:EncryptionFailed");
  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("show-key-qr").click();
  await expect(page.getByTestId("export-error")).toBeVisible();
  await shot976(page, "export-failed", testInfo);

  await openPage(page, testInfo, "keys", "?hold=saveAccountKey");
  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("save-key-file").click();
  await expect(page.getByTestId("save-key-file")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("show-key-qr")).toBeDisabled();
  await shot976(page, "export-loading", testInfo);
});

test("a phone hands the key file to its share sheet", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "keys", "?phone");
  await page.getByTestId("password").fill("correct horse battery");
  await page.getByTestId("save-key-file").click();
  // The sheet took it: nothing is said, and the password is not kept.
  await expect(page.getByTestId("password")).toHaveValue("");
  await expect(page.getByText(/Saved as/)).toHaveCount(0);
  await expect(page.getByTestId("export-error")).toHaveCount(0);
});

test("signing out", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "profile");
  await page.getByTestId("sign-out").click();
  await fits(page);
  await shot(page, "sign-out", testInfo);
  await page.getByTestId("remove-chats").click();
  await page.getByTestId("confirm-name").fill("Emil Dahl ");
  await expect(page.getByTestId("leave-confirm")).toBeDisabled();
  await page.getByTestId("leave-confirm").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "sign-out-wipe", testInfo);
  await page.getByTestId("keep-chats").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("profile-selection")).toBeVisible();
  await expect(page.getByRole("button", { name: /Emil Dahl/ })).toHaveCount(0);
  await fits(page);
  await shot(page, "profile-selection", testInfo);
  await page.getByRole("button", { name: /Astrid Holm/ }).click();
  await expect(page.getByTestId("settings-home").getByTestId("account-summary")).toContainText("Astrid Holm");

  await openPage(page, testInfo, "profile", "?fail=signOut:StorageBusy");
  await page.getByTestId("sign-out").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("leave-error")).toContainText("Couldn’t sign out");
  await shot(page, "sign-out-failed", testInfo);

  await openPage(page, testInfo, "profile", "?hold=signOut");
  await page.getByTestId("sign-out").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("leave-confirm")).toHaveAttribute("aria-busy", "true");
  await shot(page, "sign-out-loading", testInfo);
});

test("deleting the profile, and what it leaves behind", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "advanced", "?wipe=issues");
  await page.getByTestId("delete-profile").click();
  await fits(page);
  await shot(page, "delete", testInfo);
  await page.getByTestId("confirm-name").fill("Emil Dahl");
  await page.getByTestId("leave-confirm").scrollIntoViewIfNeeded();
  await shot(page, "delete-confirm", testInfo);
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("wipe-report")).toBeVisible();
  await fits(page);
  await shot(page, "report", testInfo);
  await page.getByTestId("report-more").click();
  await page.getByTestId("report-wipingLocalData").scrollIntoViewIfNeeded();
  // The next profile is still to be chosen: only the report's own button leads there.
  await page.keyboard.press("Escape");
  await page.getByTestId("report-close").scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, "report-end", testInfo);
  await page.getByTestId("report-close").click();
  await expect(page.getByTestId("profile-selection")).toBeVisible();

  // That is remembered; the choice then opens the chats.
  await page.reload();
  await expect(page.getByTestId("profile-selection")).toBeVisible();
  await page.getByRole("button", { name: /Astrid Holm/ }).click();
  await expect(page.getByTestId("shell")).toBeVisible();
  await expect(page.getByTestId("settings-home")).toHaveCount(0);
  await startOver(page);
  await openPage(page, testInfo, "advanced", "?wipe=stays");
  await page.getByTestId("delete-profile").click();
  await page.getByTestId("confirm-name").fill("Emil Dahl");
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("leave-error")).toContainText("still on this device");
  await page.getByTestId("leave-error").scrollIntoViewIfNeeded();
  await shot(page, "delete-failed", testInfo);

  await openPage(page, testInfo, "advanced", "?hold=removeAccount");
  await page.getByTestId("delete-profile").click();
  await page.getByTestId("confirm-name").fill("Emil Dahl");
  await page.getByTestId("leave-confirm").click();
  const progress = page.getByText(/This can take up to a minute/);
  await progress.scrollIntoViewIfNeeded();
  await expect(progress).toBeInViewport();
  await shot(page, "delete-loading", testInfo);
});

test("erasing everything", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "advanced");
  await page.getByTestId("erase-app-data").click();
  await fits(page);
  await shot(page, "erase", testInfo);
  await shot942(page, "erase", testInfo);
  await page.getByTestId("erase-input").fill((await page.getByTestId("erase-phrase").textContent()) ?? "");
  await page.getByTestId("erase").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  await expect(page.getByTestId("erase-sheet")).toBeHidden();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await shot942(page, "erased-welcome", testInfo);

  await startOver(page);
  await openPage(page, testInfo, "advanced","?fail=eraseAppData:StorageBusy");
  await page.getByTestId("erase-app-data").click();
  await page.getByTestId("erase-input").fill((await page.getByTestId("erase-phrase").textContent()) ?? "");
  await page.getByTestId("erase").click();
  await expect(page.getByTestId("erase-failed")).toBeVisible();
  await shot(page, "erase-failed", testInfo);
  await shot942(page, "erase-failed", testInfo);
  // The core remembers over a restart that an erase was begun (core/crates/domain/src/session/settings.rs); a page
  // that is loaded again here has another back end. What 0.1.16 kept of it in the web view is handed over at a start,
  // and the erase is owed again.
  const owed = () => page.evaluate(() => localStorage.setItem("marmot.appDataErasurePending", "true"));
  await owed();
  await page.reload();
  await expect(page.getByTestId("erase-failed")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("marmot.appDataErasurePending"))).toBeNull();

  // A read-only profile is erased like any other: Retry finishes the erasure.
  await owed();
  await page.goto("/tests/browser/settings/index.html?readonly");
  await page.getByTestId("erase").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  await expect(page.getByTestId("erase-sheet")).toBeHidden();

  await page.evaluate(() => localStorage.clear());
  await openPage(page, testInfo, "advanced","?hold=eraseAppData");
  await page.getByTestId("erase-app-data").click();
  await page.getByTestId("erase-input").fill((await page.getByTestId("erase-phrase").textContent()) ?? "");
  await page.getByTestId("erase").click();
  await expect(page.getByTestId("erase")).toHaveAttribute("aria-busy", "true");
  await shot(page, "erase-loading", testInfo);
  await shot942(page, "erase-loading", testInfo);
});

test("appearance", async ({ page }, testInfo) => {
  await openPage(page, testInfo, "appearance");
  await fits(page);
  await shot(page, "appearance", testInfo);
  const dark = testInfo.project.name.endsWith("dark");
  await page.getByRole("radio", { name: dark ? "Light" : "Dark" }).click();
  await expect(page.locator("body")).toHaveCSS("background-color", dark ? "rgb(244, 234, 214)" : "rgb(31, 22, 23)");
  await page.getByRole("radio", { name: "Same as the computer" }).click();
  await page.getByTestId("language").click();
  await expect(page.getByTestId("languages").getByRole("radio")).toHaveText([
    "System", "English", "Dansk", "Deutsch", "Español", "Suomi", "Français", "Italiano", "Português", "Русский", "Türkçe",
    "简体中文", "繁體中文",
  ]);
  await shot(page, "language", testInfo);
  await page.keyboard.press("Escape");

  // The arrow keys choose.
  await page.getByRole("radio", { name: "Light" }).click();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("radio", { name: "Same as the computer" })).toBeFocused();
  await expect(page.getByRole("radio", { name: "Same as the computer" })).toBeChecked();
});

test("the account list loading and failed", async ({ page }, testInfo) => {
  for (const [name, search] of [["loading", "?listAccounts=hold"], ["failed", "?listAccounts=fail"]] as const) {
    await page.goto(`/tests/browser/settings/index.html${search}`);
    await toSettings(page, isDesktop(testInfo));
    await expect(page.getByTestId(name === "loading" ? "loading-state" : "error-state")).toBeVisible();
    await fits(page);
    await shot(page, `home-${name}`, testInfo);
    // The profile row waits for the profile it opens: the home says why it is not there.
    await expect(page.getByTestId("settings-profile")).toHaveCount(0);
  }
});

test("a low window scrolls to the end of each sheet", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
  for (const [id, row, last] of [
    ["advanced", "delete-profile", "leave-confirm"],
    ["advanced", "erase-app-data", "erase"],
    ["keys", "key-more-options", "private-key-hint"],
  ] as const) {
    await openPage(page, testInfo, id);
    await page.getByTestId(row).click();
    await page.getByTestId(last).scrollIntoViewIfNeeded();
    await expect(page.getByTestId(last)).toBeInViewport();
    await fits(page);
    await page.keyboard.press("Escape");
  }
});

const shot968 = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/968/${name}-${project.name}.png` });

test("a profile whose private key is not on this device is offered to sign in again", async ({ page }, testInfo) => {
  // Two signed in, and Jonas Kjær signed out by the start: his key is not here.
  await openSettings(page, testInfo, "?accounts=3&keymissing");
  await otherProfiles(page);
  const row = page.getByTestId("switcher").getByTestId(/^key-missing-/);
  await expect(row).toContainText("Jonas Kjær");
  await expect(row).toContainText("Sign in again");
  await expect(row).toContainText("Its profile key isn’t stored on this device.");
  await fits(page);
  await shot968(page, "switcher", testInfo);
  await row.click();
  await expect(page.getByTestId("add-profile-sheet")).toBeVisible();
  await page.getByTestId("onboarding-back").click();

  // The choice of a profile, after signing out.
  await openPage(page, testInfo, "profile", "?accounts=3&keymissing");
  await page.getByTestId("sign-out").click();
  await page.getByTestId("leave-confirm").click();
  await expect(page.getByTestId("profile-selection")).toBeVisible();
  await expect(page.getByTestId("profile-selection").getByTestId(/^key-missing-/)).toContainText("Sign in again");
  await fits(page);
  await shot968(page, "profile-selection", testInfo);
});

test("the welcome names the profile whose private key is not on this device", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/index.html?accounts=1&keymissing");
  await expect(page.getByTestId("welcome")).toBeVisible();
  await expect(page.getByTestId("key-missing-notice")).toHaveText(
    "The profile key of Emil Dahl isn’t stored on this device. Sign in with it again to use it here.",
  );
  await fits(page);
  await shot968(page, "welcome", testInfo);
});
