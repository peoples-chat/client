// SPDX-License-Identifier: AGPL-3.0-only
// #414 (UI spec U12, U14, U17): "Search by name" in New chat, New call and the contact picker, where a pasted link or
// address still finds the person (boards 7.6.1, 7.6.4); the titles of Welcome back (7.3.1); Create profile (7.1.2).
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { fakePeople } from "../../src/backend/fake/fixtures";

const isDesktop = ({ project }: TestInfo) => project.name.startsWith("desktop");
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/414/${name}-${project.name}.png`, animations: "disabled" });
const [, bo] = fakePeople;
if (!bo) throw new Error("The fake knows too few people");

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page }) => {
  // Calls are off on a device until turned on in Developer tools (#508).
  await page.addInitScript(() => localStorage.setItem("calls.enabled", "true"));
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("New chat says Search by name, and a link or an address still finds the person", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 10, 18, 14, 8));
  await page.goto("/tests/browser/people/index.html?actions");
  await page.getByTestId("new-chat").click();
  const search = page.getByTestId("people-search");
  await expect(search).toHaveAttribute("placeholder", "Search by name");
  await expect(page.getByRole("searchbox", { name: "Search by name" })).toBeVisible();
  await fits(page);
  await shot(page, "new-chat", testInfo);

  await search.fill(`https://on.peoples.chat/${bo.npub}`);
  await expect(page.getByTestId(`person-${bo.accountIdHex}`)).toContainText("Bo Marsh");
  await expect(page.getByRole("list", { name: "Contacts" })).toHaveCount(0);
  await shot(page, "new-chat-link", testInfo);

  await search.fill("bo@example.com");
  await expect(page.getByTestId(`person-${bo.accountIdHex}`)).toContainText("Bo Marsh");
  await expect(page.getByRole("img", { name: "Verified address" })).toBeVisible();
  await fits(page);
  await shot(page, "new-chat-address", testInfo);
});

test("New call says Search by name", async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date(2026, 11, 5, 21, 40) });
  await page.clock.pauseAt(new Date(2026, 11, 5, 21, 40, 1));
  await page.goto("/tests/browser/calls/index.html?calllog");
  await page.getByTestId(isDesktop(testInfo) ? "rail-calls" : "tab-calls").click();
  await page.getByTestId("new-call").click();
  const sheet = page.getByTestId("new-call-sheet");
  await expect(sheet.getByTestId("new-call-search")).toHaveAttribute("placeholder", "Search by name");
  await fits(page);
  await shot(page, "new-call", testInfo);
});

test("the contact picker says Search by name", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-03-02T09:30:00Z"));
  await page.goto("/");
  await page.getByRole("button", { name: /^Ana/ }).first().click();
  await page.getByTestId("attach-button").click();
  if (isDesktop(testInfo)) {
    await page.getByRole("menu", { name: "Add attachment" }).getByRole("menuitem", { name: "Contact" }).click();
  } else {
    const more = page.getByTestId("attach-option-more");
    if (await more.isVisible()) await more.click();
    await page.getByTestId("attach-option-contact").click();
  }
  const picker = page.getByTestId("contact-picker");
  await expect(picker.getByTestId("contact-picker-search")).toHaveAttribute("placeholder", "Search by name");
  await fits(page);
  await shot(page, "contact-picker", testInfo);
});

test("Welcome back: I have my other device here, then Use my profile key", async ({ page }, testInfo) => {
  // A phone's: a computer's first screen is the code to link it, and its Use my profile key goes to the key (#413).
  await page.goto("/tests/browser/onboarding/setup.html?phone=ios&link");
  await page.getByTestId("sign-in").click();
  const chooser = page.getByTestId("welcome-back");
  await expect(chooser.locator("button.way-in")).toHaveCount(2);
  await expect(page.getByTestId("way-link").locator(".way-in-title")).toHaveText("I have my other device here");
  await expect(page.getByTestId("way-key").locator(".way-in-title")).toHaveText("Use my profile key");
  await fits(page);
  await shot(page, "welcome-back", testInfo);
});

test("Create profile: photo, name with its helper, and the key card", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/onboarding/index.html");
  await page.getByTestId("create-account").click();
  await page.getByTestId("name").fill("Emil Dahl");
  const form = page.getByTestId("create-profile");
  await expect(form).toContainText("Shown to the people you chat with. You can change it later.");
  await expect(form).toContainText("Your profile key is created on this device. Nobody else holds a copy.");
  await fits(page);
  await shot(page, "create-profile", testInfo);
});
