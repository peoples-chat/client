// SPDX-License-Identifier: AGPL-3.0-only
// The relay steps, their editor, the search on another relay, and the recovery of a setup that cannot be read.
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const address = (search: string) => `/tests/browser/onboarding/setup.html${search}`;
const shot = (page: Page, name: string, { project }: TestInfo) =>
  page.screenshot({ path: `evidence/217/${name}-${project.name}.png` });

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(page.viewportSize()?.height);
  for (const panel of await page.locator("main.profile-fields, .ui-modal-body").all()) {
    expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
}

async function open(page: Page, setup: string, more = "") {
  await page.goto(address(`?setup=${setup}${more}`));
  await page.getByTestId("review").click();
  await expect(page.getByTestId("setup-callout")).toBeVisible();
}

async function end(page: Page) {
  await page.locator("main.profile-fields").evaluate((element) => element.scrollTo(0, element.scrollHeight));
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const steps: [setup: string, text: string][] = [
  ["relays", "You can use the defaults below, or search a server you’ve used before."],
  ["relays-attention", "Your servers need attention"],
  ["relays-search", "Search these servers for your existing settings."],
  ["relays-repair", "Saving publishes only the changes below."],
  ["relays-current", "Choose a server change"],
  ["relays-begun", "Your server update didn’t finish"],
  ["relays-invalid", "Check your server addresses"],
  ["inbox", "Your inbox servers"],
  ["inbox-unchecked", "Your inbox servers"],
];

for (const [setup, text] of steps) {
  test(`step ${setup}`, async ({ page }, testInfo) => {
    await open(page, setup);
    await expect(page.getByTestId("setup-callout")).toContainText(text);
    await fits(page);
    await shot(page, `step-${setup}`, testInfo);
    // The actions stay in sight, and the list scrolls between them and the title.
    const list = await page.locator("main.profile-fields").boundingBox();
    expect(list?.height).toBeGreaterThan(200);
    for (const button of await page.locator(".setup-actions button").all()) await expect(button).toBeInViewport({ ratio: 1 });
    await end(page);
    await shot(page, `step-${setup}-end`, testInfo);
    await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 480 });
    await fits(page);
    await expect(page.locator(".setup-actions button").first()).toBeInViewport();
  });
}

test("a suggestion, from the request to the review", async ({ page }, testInfo) => {
  await open(page, "relays-attention", "&hold=proposeOnboardingRelayRepair");
  await page.getByTestId("relay-suggest").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Preparing changes…");
  await fits(page);
  await shot(page, "suggest-working", testInfo);
  await open(page, "relays-attention", "&fail=proposeOnboardingRelayRepair:Publish");
  await page.getByTestId("relay-suggest").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Couldn’t prepare your server changes");
  await fits(page);
  await shot(page, "suggest-failed", testInfo);
  await page.getByTestId("relay-suggest").click();
  await expect(page.getByTestId("repair-added")).toBeVisible();
  await shot(page, "suggest-review", testInfo);
});

test("the editor, with the keyboard", async ({ page }, testInfo) => {
  await open(page, "relays-attention");
  await page.getByTestId("relay-edit").press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Edit servers" })).toBeFocused();
  await fits(page);
  await shot(page, "editor-empty", testInfo);
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("add-relay")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("relay-url")).toBeFocused();
  await fits(page);
  await shot(page, "entry-new", testInfo);
  await page.keyboard.type("relay.example.com");
  await page.getByTestId("relay-reads").press("Space");
  await page.getByTestId("relay-writes").press("Space");
  await page.getByTestId("relay-save").press("Enter");
  await expect(page.getByRole("alert")).toHaveCount(2);
  await fits(page);
  await shot(page, "entry-invalid", testInfo);
  await page.getByTestId("relay-url").fill("wss://relay.example.com");
  await page.getByTestId("relay-writes").press("Space");
  await page.getByTestId("relay-url").press("Enter");
  // The focus is where the sheet was opened.
  await expect(page.getByTestId("add-relay")).toBeFocused();
  for (const url of ["wss://a-relay-with-a-very-long-name.and-a-path.example/of/some/length", "wss://other.example.com"]) {
    await page.getByTestId("add-relay").click();
    await page.getByTestId("relay-url").fill(url);
    await page.getByTestId("relay-save").click();
  }
  await expect(page.getByTestId("draft-relay")).toHaveCount(3);
  await fits(page);
  await shot(page, "editor-list", testInfo);
  await page.getByTestId("draft-relay").first().click();
  await shot(page, "entry-edit", testInfo);
  await page.getByTestId("relay-remove").click();
  await expect(page.getByTestId("add-relay")).toBeFocused();
  for (const row of [page.getByTestId("draft-relay").first(), page.getByTestId("add-relay")]) {
    expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByTestId("review-changes").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Review your server changes");
  await fits(page);
  await shot(page, "editor-review", testInfo);
  await page.getByTestId("relay-edit").click();
  await expect(page.getByTestId("relay-question")).toBeVisible();
  await fits(page);
  await shot(page, "edit-question", testInfo);
});

test("the editor, when something is wrong", async ({ page }, testInfo) => {
  await open(page, "relays-current", "&fail=proposeOnboardingRelays:Publish");
  await page.getByTestId("relay-edit").click();
  await page.getByTestId("review-changes").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Check the highlighted server before continuing.");
  await fits(page);
  await shot(page, "editor-invalid", testInfo);
  await page.getByTestId("draft-relay").last().click();
  await page.getByTestId("relay-url").fill("wss://relay.example.com");
  await page.getByTestId("relay-save").click();
  await page.getByTestId("review-changes").click();
  await expect(page.getByTestId("review-changes")).toHaveText("Try again");
  await fits(page);
  await shot(page, "editor-failed", testInfo);
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Your server draft is still available.");
  await shot(page, "step-draft-failed", testInfo);

  await open(page, "relays-current", "&hold=proposeOnboardingRelays");
  await page.getByTestId("relay-replaceWithDefaults").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Preparing changes…");
  await shot(page, "replace-working", testInfo);

  await open(page, "inbox-unchecked");
  await page.getByTestId("relay-replaceWithDefaults").click();
  await expect(page.getByTestId("relay-question")).toBeVisible();
  await fits(page);
  await shot(page, "replace-question", testInfo);
  await page.keyboard.press("Escape");
  await page.getByTestId("relay-edit").click();
  await page.getByTestId("add-relay").click();
  await fits(page);
  await shot(page, "entry-inbox", testInfo);
});

test("a search on another relay", async ({ page }, testInfo) => {
  await open(page, "relays-search", "&fail=setOnboardingDiscoveryRelays:Publish");
  await page.getByTestId("relay-discovery").click();
  await expect(page.getByRole("heading", { level: 1, name: "Find server settings" })).toBeFocused();
  await fits(page);
  await shot(page, "search-empty", testInfo);
  await page.getByTestId("discovery-url").fill("relay.example.com");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Enter a valid server address, like wss://relay.example.com.");
  await shot(page, "search-invalid", testInfo);
  await page.getByTestId("discovery-url").fill("wss://relay.example.com");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("setup-callout")).toContainText("Couldn’t find your settings. Try another server.");
  await fits(page);
  await shot(page, "search-failed", testInfo);
  await page.getByTestId("onboarding-back").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Couldn’t find your server settings");
  await shot(page, "step-search-failed", testInfo);

  await open(page, "relays-search", "&hold=setOnboardingDiscoveryRelays");
  await page.getByTestId("relay-discovery").click();
  await page.getByTestId("discovery-url").fill("wss://relay.example.com");
  await page.getByTestId("search-relay").click();
  await expect(page.getByTestId("setup-callout")).toContainText("Searching…");
  await shot(page, "search-working", testInfo);
});

test("profiles whose setup cannot be read", async ({ page }, testInfo) => {
  await page.goto(address("?broken=1&out=1"));
  await page.getByTestId("sign-in").click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign-in recovery" })).toBeFocused();
  await fits(page);
  await shot(page, "recovery", testInfo);
  await end(page);
  await shot(page, "recovery-end", testInfo);
  await page.getByTestId("onboarding-back").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Copy code" }).first()).toBeFocused();
  for (const id of ["recover", "remove"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(id)).toBeFocused();
  }
  await page.getByTestId("remove").press("Enter");
  await expect(page.getByTestId("cancel")).toBeFocused();
  await fits(page);
  await shot(page, "recovery-remove-question", testInfo);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("remove")).toBeFocused();
  await page.getByTestId("recover").click();
  await fits(page);
  await shot(page, "recovery-question", testInfo);
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("recovery-broken")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await fits(page);
  await shot(page, "recovery-ready", testInfo);
  await page.getByTestId("ready-sign-in").first().click();
  await expect(page.getByTestId("key")).toBeFocused();
  await fits(page);
  await shot(page, "recovery-key", testInfo);
});

test("a recovery that takes long, fails, or leaves nobody", async ({ page }, testInfo) => {
  await page.goto(address("?broken=2&hold=recoverOnboarding"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("recover").first().click();
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("recover").first()).toHaveAttribute("aria-busy", "true");
  await fits(page);
  await shot(page, "recovery-working", testInfo);

  await page.goto(address("?broken=1&fail=recoverOnboarding:StorageBusy"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("recover").click();
  await page.getByTestId("confirm").click();
  await expect(page.getByRole("alert")).toHaveText("Couldn’t recover setup. Try again.");
  await fits(page);
  await shot(page, "recovery-failed", testInfo);

  await page.goto(address("?broken=1"));
  await page.getByTestId("sign-in").click();
  await page.getByTestId("remove").click();
  await page.getByTestId("confirm").click();
  await expect(page.getByTestId("sign-in-message")).toHaveText("Profile removed from this device.");
  await fits(page);
  await shot(page, "recovery-removed", testInfo);
});

test("profiles that are being loaded", async ({ page }, testInfo) => {
  await page.goto(address("?broken=1&hold=cachedIdentities"));
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("loading-state")).toBeVisible();
  await fits(page);
  await shot(page, "recovery-loading", testInfo);
});
