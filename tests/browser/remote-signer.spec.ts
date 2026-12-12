// SPDX-License-Identifier: AGPL-3.0-only
// The remote signer (NIP-46): sign-in from the start and from adding a profile, and the account's signer in settings, on
// the fake back end at both widths, light and dark. Screenshots in evidence/914.
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { openSettingsRow } from "./advanced";
import { toSettings } from "./shell/toSettings";

const link = "bunker://key?relay=wss://relay.example&secret=s";
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/914/${name}-${project.name}.png` });

/** Nothing goes beyond the window, nor beyond the side of a panel. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  for (const main of await page.locator("main.profile-fields").all()) {
    expect(await main.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

async function openFlow(page: Page, search = "") {
  await page.goto(`/tests/browser/onboarding/setup.html${search}`);
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("key")).toBeFocused();
  await page.getByTestId("use-remote-signer").click();
  await expect(page.getByTestId("remote-signer")).toBeVisible();
}

async function toReview(page: Page, search = "") {
  await openFlow(page, search);
  await page.getByTestId("signer-method-link").click();
  await page.getByTestId("signer-link").fill(link);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("signer-review")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("sign-in: the way in, the methods, the link and the review, by keyboard", async ({ page }, testInfo) => {
  const errors = watchErrors(page);
  await page.goto("/tests/browser/onboarding/setup.html");
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("use-remote-signer")).toHaveText("Use a remote signer");
  await shot(page, "sign-in-entry", testInfo);

  await page.getByTestId("use-remote-signer").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Remote signer");
  await fits(page);
  await shot(page, "choose", testInfo);

  // The keyboard reaches both methods, and Enter opens one.
  await page.getByTestId("onboarding-back").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("signer-method-link")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("signer-method-code")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("signer-link")).toBeFocused();
  await expect(page.getByTestId("signer-link")).toHaveAttribute("type", "password");
  await fits(page);
  await shot(page, "link-empty", testInfo);

  await page.getByTestId("signer-link").fill("nsec1abc");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Paste a link that starts with bunker://");
  await fits(page);
  await shot(page, "link-error", testInfo);

  await page.getByTestId("signer-link").fill(link);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Allow this signer");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await fits(page);
  await shot(page, "review", testInfo);
  await page.getByTestId("signer-review-details").click();
  await expect(page.getByTestId("signer-grant")).toHaveCount(15);
  await fits(page);
  await shot(page, "review-details", testInfo);

  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("remote-signer")).toBeHidden();
  expect(errors).toEqual([]);
});

test("sign-in: a bunker link in the key field opens the review", async ({ page }) => {
  await page.goto("/tests/browser/onboarding/setup.html");
  await page.getByTestId("sign-in").click();
  await page.getByTestId("key").fill(link);
  await expect(page.getByTestId("submit-key")).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("signer-review")).toBeVisible();
});

test("sign-in: loading, the connection code, a browser check and failures", async ({ page }, testInfo) => {
  const errors = watchErrors(page);
  await toReview(page, "?hold=connectRemoteSignerPairing");
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-progress")).toContainText("Connecting to your signer…");
  await fits(page);
  await shot(page, "connecting", testInfo);

  await openFlow(page, "?hold=connectRemoteSignerPairing");
  await page.getByTestId("signer-method-code").click();
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-code")).toContainText("Waiting for your signer…");
  // The code is too long for a QR code, so the screen asks to copy it, not to scan it.
  await expect(page.getByTestId("signer-code")).toContainText("Connect your signer");
  await expect(page.getByTestId("signer-code")).not.toContainText(/scan/i);
  await fits(page);
  await shot(page, "code", testInfo);

  await toReview(page, "?approval=https://signer.example/approve");
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-approval")).toContainText(
    "Open signer.example in your browser, finish there, then come back.",
  );
  await expect(page.getByTestId("signer-approval-done")).toBeHidden();
  await fits(page);
  await shot(page, "approval", testInfo);

  await toReview(page, "?nip46=rejected");
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-error")).toHaveText("Your signer declined the request.");
  await expect(page.getByTestId("signer-retry")).toHaveText("Try again");
  await fits(page);
  await shot(page, "failed", testInfo);

  await toReview(page, "?nip46=loggedOut");
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-retry")).toHaveText("Start over");
  await shot(page, "failed-start-over", testInfo);
  expect(errors).toEqual([]);
});

async function openAccount(page: Page, testInfo: TestInfo, search: string) {
  await page.goto(`/tests/browser/settings/index.html${search}`);
  await toSettings(page, isDesktop(testInfo));
  // Advanced's "Signer app" (U13).
  await openSettingsRow(page, "signer");
  await expect(page.getByTestId("page-signer")).toBeVisible();
}

test("account: the signer's status and what each state offers", async ({ page }, testInfo) => {
  const errors = watchErrors(page);
  for (const [health, rows] of [
    ["paired", ["signer-disconnect"]],
    ["unreachable", ["signer-retry", "signer-pairAgain", "signer-disconnect"]],
    ["approvalNeeded", ["signer-openApproval", "signer-disconnect"]],
    ["permissionReview", ["signer-review", "signer-disconnect"]],
    ["pairingEnded", ["signer-pairAgain"]],
  ] as const) {
    await openAccount(page, testInfo, `?signer=${health}`);
    await expect(page.getByTestId("signer-info")).toHaveAttribute("data-health", health);
    for (const row of rows) await expect(page.getByTestId(row)).toBeVisible();
    await page.getByTestId("signer-info").scrollIntoViewIfNeeded();
    await fits(page);
    await shot(page, `account-${health}`, testInfo);
    await page.evaluate(() => localStorage.clear());
  }

  await openAccount(page, testInfo, "?signer=paired&hold=remoteSignerStatus");
  await expect(page.getByTestId("signer-status-loading")).toBeVisible();
  await shot(page, "account-loading", testInfo);
  await page.evaluate(() => localStorage.clear());

  await openAccount(page, testInfo, "?signer=paired&fail=remoteSignerStatus:StorageBusy");
  await expect(page.getByTestId("signer-status-failed")).toBeVisible();
  await shot(page, "account-error", testInfo);
  await page.evaluate(() => localStorage.clear());

  await openAccount(page, testInfo, "?signer=paired");
  await page.getByTestId("signer-disconnect").click();
  await expect(page.getByTestId("signer-disconnect-question")).toContainText("Disconnect the signer?");
  await shot(page, "account-disconnect", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("signer-info")).toHaveAttribute("data-health", "pairingEnded");
  await page.evaluate(() => localStorage.clear());

  await openAccount(page, testInfo, "?signer=permissionReview");
  await page.getByTestId("signer-review").click();
  await expect(page.getByTestId("signer-review-dialog")).toBeVisible();
  await shot(page, "account-review", testInfo);
  await page.getByTestId("signer-review-approve").click();
  await expect(page.getByTestId("signer-info")).toHaveAttribute("data-health", "paired");
  await page.evaluate(() => localStorage.clear());

  await openAccount(page, testInfo, "?signer=pairingEnded");
  await page.getByTestId("signer-pairAgain").click();
  await expect(page.getByTestId("signer-pair-sheet")).toBeVisible();
  await shot(page, "account-pair-again", testInfo);
  await page.getByTestId("signer-method-link").click();
  await page.getByTestId("signer-link").fill(link);
  await page.getByTestId("signer-continue").click();
  await page.getByTestId("signer-approve").click();
  await expect(page.getByTestId("signer-pair-sheet")).toBeHidden();
  await expect(page.getByTestId("signer-info")).toHaveAttribute("data-health", "paired");
  expect(errors.filter((error) => !error.includes("StorageBusy"))).toEqual([]);
});
