// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { stopClock } from "./clock";

const key = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
const address = (search = "") => `/tests/browser/onboarding/setup.html${search}`;
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/216/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  // Nor does anything in a panel go beyond its side.
  for (const main of await page.locator("main.profile-fields").all()) {
    expect(await main.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
}

async function openForm(page: Page, search = "") {
  await page.goto(address(search));
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("key")).toBeFocused();
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("the key: empty, wrong, right, shown, and its order with the keyboard", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await openForm(page);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByTestId("submit-key")).toBeDisabled();
  await fits(page);
  await shot(page, "key-empty", testInfo);

  await page.getByTestId("key").fill("nsec1wrong");
  await expect(page.getByRole("alert")).toHaveText("That profile key isn't valid. Check it and try again.");
  await fits(page);
  await shot(page, "key-invalid", testInfo);

  await page.getByTestId("key").fill(key);
  await expect(page.getByTestId("key")).toHaveAttribute("type", "password");
  await shot(page, "key-valid", testInfo);
  await page.getByTestId("onboarding-back").focus();
  for (const id of ["key", "key-reveal", "key-clear", "key-file", "use-remote-signer", "submit-key"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await page.getByTestId("key-reveal").click();
  await expect(page.getByTestId("key")).toHaveAttribute("type", "text");
  await fits(page);
  await shot(page, "key-shown", testInfo);
  for (const id of ["key-reveal", "key-clear", "onboarding-back"]) {
    expect((await page.getByTestId(id).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  expect(errors).toEqual([]);
});

test("signing in, and what it asks first", async ({ page }, testInfo) => {
  await openForm(page, "?hold=beginOnboarding");
  await page.getByTestId("key").fill(key);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("submit-key")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("key")).toHaveValue("");
  await shot(page, "key-signing-in", testInfo);

  for (const [code, name] of [
    ["AccountSetupRecoveryRequired", "key-recover"],
    ["AccountUnlinked", "key-unlinked"],
  ] as const) {
    await openForm(page, `?fail=beginOnboarding:${code}`);
    await page.getByTestId("key").fill(key);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("cancel")).toBeFocused();
    await fits(page);
    await shot(page, name, testInfo);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("key")).toBeFocused();
  }

  await page.clock.install();
  await openForm(page, "?fail=beginOnboarding:Publish");
  await page.getByTestId("key").fill(key);
  await stopClock(page);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast")).toContainText("Profile setup can be resumed. Try signing in again.");
  await fits(page);
  await shot(page, "key-failed", testInfo);
});

test("from the key to the chats, with the keyboard", async ({ page }, testInfo) => {
  await openForm(page);
  await page.getByTestId("key").fill(key);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("review")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await fits(page);
  await shot(page, "checklist-review", testInfo);
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("check-singleDevice")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("review")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Chats on this device" })).toBeFocused();
  await fits(page);
  await shot(page, "device", testInfo);
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("acknowledge")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("open-chats")).toBeVisible();
  await fits(page);
  await shot(page, "checklist-ready", testInfo);
  await page.getByTestId("open-chats").click();
  await expect(page.getByTestId("shell")).toBeVisible();
});

const checklists: [name: string, search: string, title: string][] = [
  ["checklist-loading", "?setup=checking&hold=advanceOnboarding", "Getting ready to chat"],
  ["checklist-stalled", "?setup=stalled", "Checks didn’t finish"],
  ["checklist-optional", "?setup=profile", "A little more to do"],
  ["checklist-fix", "?setup=relays", "A little more to do"],
  ["checklist-failed", "?setup=device&fail=activateAccountScope:StorageBusy", "Couldn’t continue signing in"],
  ["checklist-cancelled", "?setup=cancelled", "Sign-in cancelled"],
];

for (const [name, search, title] of checklists) {
  test(name, async ({ page }, testInfo) => {
    await page.goto(address(search));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await fits(page);
    await shot(page, name, testInfo);
  });
}

test("the sign-in is left, also when that takes long or fails", async ({ page }, testInfo) => {
  await page.goto(address("?setup=device&hold=cancelOnboarding"));
  await page.getByTestId("setup-close").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Closing sign-in");
  await shot(page, "checklist-closing", testInfo);
  await page.goto(address("?setup=device&fail=cancelOnboarding:StorageBusy"));
  await page.getByTestId("setup-close").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Couldn’t close sign-in");
  await shot(page, "checklist-not-closed", testInfo);
  await page.getByTestId("setup-retry").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
});

const steps: [setup: string, text: string][] = [
  ["device-other", "most recently on November 4, 2026."],
  ["device-unknown", "We couldn’t check whether this profile uses another app or device"],
  ["device-failed", "Couldn’t check for other devices"],
  ["messaging", "Couldn’t prepare secure messaging"],
  ["stuck", "This sign-in can’t continue from here."],
  ["follows", "This sign-in can’t continue from here."],
  ["profile", "Add your profile"],
  ["profile-failed", "Couldn’t load your profile"],
  ["profile-review", "Review your profile"],
  ["profile-interrupted", "Your profile update didn’t finish"],
  ["relays", "Set up your servers"],
  ["relays-search", "Couldn’t find your server settings"],
  ["relays-proposal", "Review your server changes"],
  ["relays-invalid", "every address must be valid. Edit the servers below to continue."],
  ["relays-manual", "There’s no change ready to save. Edit your current servers"],
  ["inbox", "Your inbox servers"],
  ["inbox-invalid", "This inbox server list is invalid. Edit the addresses"],
];

for (const [setup, text] of steps) {
  test(`step ${setup}`, async ({ page }, testInfo) => {
    await page.goto(address(`?setup=${setup}`));
    await page.getByTestId("review").click();
    await expect(page.getByTestId("setup-callout")).toContainText(text);
    await fits(page);
    await shot(page, `step-${setup}`, testInfo);
    // A low window scrolls, and keeps the actions.
    await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
    await fits(page);
    await expect(page.locator(".setup-actions button").first()).toBeInViewport();
  });
}

test("what a step asks, does and says when it failed", async ({ page }, testInfo) => {
  await page.goto(address("?setup=relays-proposal"));
  await page.getByTestId("review").click();
  await page.getByTestId("relay-approve").click();
  await expect(page.getByTestId("relay-question")).toContainText("Save without a full check?");
  await fits(page);
  await shot(page, "step-relays-unchecked", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("relay-approve")).toBeFocused();
  await page.getByTestId("relay-discard").click();
  await shot(page, "step-relays-discard", testInfo);
  await page.keyboard.press("Escape");

  await page.goto(address("?setup=relays&hold=useOnboardingRecommendedRelays"));
  await page.getByTestId("review").click();
  await page.getByTestId("relay-defaults").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Saving…");
  await shot(page, "step-relays-saving", testInfo);

  await page.goto(address("?setup=relays&fail=useOnboardingRecommendedRelays:Publish"));
  await page.getByTestId("review").click();
  await page.getByTestId("relay-defaults").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Couldn’t save your servers");
  await expect(page.getByTestId("relay-defaults")).toHaveText("Try again");
  await fits(page);
  await shot(page, "step-relays-failed", testInfo);

  await page.goto(address("?setup=profile"));
  await page.getByTestId("review").click();
  await page.getByTestId("name").fill("Christina Alexandra Wilhelmina Frederikke Østergaard-Kjærsgaard");
  await page.getByTestId("about").fill("A line about me.\n".repeat(12));
  await fits(page);
  await shot(page, "step-profile-long", testInfo);
  await page.getByTestId("step-skip").click();
  await expect(page.getByTestId("discard-question")).toBeVisible();
  await shot(page, "step-profile-discard", testInfo);

  await page.goto(address("?setup=stuck"));
  await page.getByTestId("review").click();
  await page.getByTestId("cancel-sign-in").click();
  await expect(page.getByTestId("cancel-question")).toContainText("Keep signing in");
  await fits(page);
  await shot(page, "step-cancel", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("welcome")).toBeVisible();
});
