// SPDX-License-Identifier: AGPL-3.0-only
// Welcome back with the password-protected copy of a key (#1010): pasted, opened as a file, or scanned on a phone with the
// browser's own camera, which shows a film of the code that Export key shows (#976).
import { chromium, expect, type Page, test as base, type TestInfo } from "@playwright/test";
import { systemChrome } from "../../playwright.config";
import { fakeKeyPassword, fakeProtectedKey } from "../../src/backend/fake/areas/key_export";
import { film } from "./lock/camera";

const address = (search = "") => `/tests/browser/onboarding/setup.html${search}`;
const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/1010/${name}-${project.name}.png`, animations: "disabled" });

/** A page of a browser whose camera sees that code. */
const test = base.extend<{ sees: (code: string) => Promise<Page> }>({
  sees: async ({ baseURL, viewport, colorScheme }, use, testInfo) => {
    const browsers: Awaited<ReturnType<typeof chromium.launch>>[] = [];
    await use(async (code) => {
      const path = film(`${testInfo.project.name}-${testInfo.testId}`, code);
      const browser = await chromium.launch({
        channel: systemChrome ? "chrome" : undefined,
        args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${path}`],
      });
      browsers.push(browser);
      const context = await browser.newContext({ baseURL, viewport, colorScheme, reducedMotion: "reduce", permissions: ["camera"] });
      return context.newPage();
    });
    for (const browser of browsers) await browser.close();
  },
});

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  for (const main of await page.locator("main.profile-fields").all()) {
    expect(await main.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
}

async function openForm(page: Page, search = "") {
  await page.goto(address(search));
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("key")).toBeFocused();
}

base.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

base("Welcome back: paste, a file, and a scan on a phone", async ({ page }, testInfo) => {
  await openForm(page, isDesktop(testInfo) ? "" : "?phone=android");
  await expect(page.getByTestId("key-paste")).toBeVisible();
  await expect(page.getByTestId("key-file")).toHaveText("Open a file");
  if (isDesktop(testInfo)) await expect(page.getByTestId("key-scan")).toHaveCount(0);
  else await expect(page.getByTestId("key-scan")).toHaveText("Scan a QR code");
  for (const id of ["key-file", "submit-key"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await fits(page);
  await shot(page, "welcome-back", testInfo);
});

base("a protected copy that is pasted asks for its password; a wrong one says so, the right one signs in", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openForm(page);
  await page.getByTestId("key").fill(fakeProtectedKey);
  await expect(page.getByText("Protected with a password. You enter it next.")).toBeVisible();
  await fits(page);
  await shot(page, "protected-pasted", testInfo);
  await page.getByTestId("submit-key").click();
  await expect(page.getByRole("heading", { name: "Enter the password" })).toBeVisible();
  await expect(page.getByTestId("key-password")).toBeFocused();
  await expect(page.getByTestId("key-password")).toHaveAttribute("type", "password");
  await fits(page);
  await shot(page, "password", testInfo);

  await page.getByTestId("key-password").fill("not the password");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("That password doesn’t open this key. Check it and try again.");
  await expect(page.getByTestId("key-password")).toHaveValue("");
  await fits(page);
  await shot(page, "password-wrong", testInfo);

  await page.getByTestId("key-password").fill(fakeKeyPassword);
  await page.getByTestId("submit-password").click();
  await expect(page.getByTestId("account-setup")).toBeVisible();
  // The password is nowhere in the page, nor in its address.
  expect(await page.content()).not.toContain(fakeKeyPassword);
  expect(page.url()).not.toContain(fakeKeyPassword);
  expect(errors).toEqual([]);
});

base("a file: the protected copy asks for its password, anything else says it holds no key", async ({ page }, testInfo) => {
  await openForm(page);
  const choose = async (text: string) => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("key-file").click();
    await (await chooser).setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  };
  await choose("shopping list\n");
  await expect(page.getByRole("alert")).toHaveText("This file doesn't contain a profile key.");
  await fits(page);
  await shot(page, "file-not-a-key", testInfo);
  await choose(`${fakeProtectedKey}\n`);
  await expect(page.getByTestId("key-password-step")).toBeVisible();
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

base("a phone whose camera was refused tells why", async ({ page }, testInfo) => {
  test.skip(isDesktop(testInfo), "A computer has no scan");
  await openForm(page, "?phone=android&camera=denied");
  await page.getByTestId("key-scan").click();
  await expect(page.getByTestId("key-scanner").getByTestId("scanner-denied")).toContainText(
    "Camera access denied. Enable it in Settings to scan QR codes.",
  );
  await fits(page);
  await shot(page, "scan-camera-refused", testInfo);
});

test("the code of a protected copy is scanned on a phone, and asks for its password", async ({ sees }, testInfo) => {
  test.skip(isDesktop(testInfo), "A computer has no scan");
  const page = await sees(fakeProtectedKey);
  await page.goto(address("?phone=android"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("key-scan").click();
  await expect(page.getByTestId("key-password-step")).toBeVisible();
  await expect(page.getByTestId("key-scanner")).toHaveCount(0);
  await page.getByTestId("key-password").fill(fakeKeyPassword);
  await page.getByTestId("submit-password").click();
  await expect(page.getByTestId("account-setup")).toBeVisible();
});

test("another code gets a hint, and the scanner stays open", async ({ sees }, testInfo) => {
  test.skip(isDesktop(testInfo), "A computer has no scan");
  const page = await sees("https://example.com/menu");
  await page.goto(address("?phone=android"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("key-scan").click();
  await expect(page.getByTestId("scanner-hint")).toHaveText("This QR code doesn't contain a profile key.");
  await fits(page);
  await shot(page, "scan-not-a-key", testInfo);
});
