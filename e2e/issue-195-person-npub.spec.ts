// #195: the profile a link or code opens shows the person's key as an npub, with Copy. Runs against
// the real core. The link is NIP-19's example key, as in the #189 spec; Message is never tapped.
import { mkdirSync } from "node:fs";
import { $, browser, expect } from "@wdio/globals";

const EVIDENCE = "evidence/195";
mkdirSync(EVIDENCE, { recursive: true });

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const KEY_HEX = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

type E2eWindow = {
  peoplesChatE2eScan?: (text: string) => void;
  __TAURI__: { event: { emit: (event: string, payload: unknown) => Promise<void> } };
};

/** Opens `link` in the app, as the deep-link plugin does when the system opens it (#187). */
async function open(link: string) {
  await browser.execute(
    (url) => (window as unknown as E2eWindow).__TAURI__.event.emit("deep-link://new-url", [url]),
    link,
  );
}

/** Shows the light or dark theme whatever the system's is, by switching the dark rules on or off. */
async function showTheme(theme: "light" | "dark") {
  await browser.execute((dark: boolean) => {
    const w = window as unknown as { darkRules?: CSSMediaRule[] };
    w.darkRules ??= [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule)
      .filter((rule) => rule.media.mediaText.includes("prefers-color-scheme"));
    for (const rule of w.darkRules) rule.media.mediaText = dark ? "all" : "not all";
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, theme === "dark");
  await browser.pause(300); // for the colours to settle
}

async function screenshots(name: string) {
  for (const theme of ["light", "dark"] as const) {
    await showTheme(theme);
    await browser.saveScreenshot(`${EVIDENCE}/${name}-${theme}.png`);
  }
}

describe("issue 195: a person's key as an npub on their profile", () => {
  before(async () => {
    await $('[data-testid="welcome-create-account"]').click();
    await $('[data-testid="create-profile-name"]').setValue("Person Check 195");
    await $('[data-testid="create-profile-continue"]').click();
    // Publishing the account can take a while on public relays.
    await $('[data-testid="tab-settings"]').waitForDisplayed({ timeout: 90_000 });
  });

  it("shows the npub for an opened link, with Copy", async () => {
    await open(`https://on.peoples.chat/${NPUB}`);
    await $('[data-testid="person-key"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-key"]')).toHaveText(NPUB);
    await screenshots("person");

    await $('[data-testid="person-key-copy"]').click();
    // WebKit's driver refuses to read the system clipboard; the copied text has a Vitest test
    // (src/screens/issue-195-person-npub.test.ts), so here the app's confirmation is enough.
    await expect($('[data-testid="person-key-copy"]')).toHaveText("Copied");
  });

  it("shows it for a contact, scanned from a code with the hex key", async () => {
    await $('[data-testid="person-add"]').click();
    await $('[data-testid="person-saved"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-key"]')).toHaveText(NPUB);
    await $('[data-testid="header-leading"]').click();

    await $('[data-testid="chats-new-chat"]').click();
    await $('[data-testid="new-chat-scan"]').click();
    await browser.waitUntil(() =>
      browser.execute(() => typeof (window as unknown as E2eWindow).peoplesChatE2eScan === "function"),
    );
    await browser.execute((code) => (window as unknown as E2eWindow).peoplesChatE2eScan?.(code), KEY_HEX);
    await $('[data-testid="person-saved"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-key"]')).toHaveText(NPUB);
    await screenshots("contact");
    await $('[data-testid="header-leading"]').click();
    await $('[data-testid="header-leading"]').click();
  });

  // The data folder is shared by every spec in a run: leave it without an account, as found.
  after(async () => {
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-account"]').click();
    await $('[data-testid="account-delete"]').click();
    await $('[data-testid="account-delete-confirm"]').click();
    await $('[data-testid="welcome-screen"]').waitForDisplayed({ timeout: 60_000 });
  });
});
