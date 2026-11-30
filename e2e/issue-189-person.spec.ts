// #189: a link that opens the app, and a scanned code, open the person's profile. Runs against the
// real core. The link is NIP-19's example key, whose owner has a profile on public relays; the test
// asks only for some name, and never taps Message, which would send that person an invitation.
// Message has Vitest tests (src/screens/issue-189-person.test.ts).
import { mkdirSync } from "node:fs";
import { $, browser, expect } from "@wdio/globals";

const EVIDENCE = "evidence/189";
mkdirSync(EVIDENCE, { recursive: true });

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const KEY_HEX = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
const LINK = `https://on.peoples.chat/${NPUB}`;
const TOKEN = "3f9a0c2e7b5d1a8c4e6f";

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

async function scan(text: string) {
  await browser.waitUntil(() =>
    browser.execute(() => typeof (window as unknown as E2eWindow).peoplesChatE2eScan === "function"),
  );
  await browser.execute((code) => (window as unknown as E2eWindow).peoplesChatE2eScan?.(code), text);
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

describe("issue 189: a link or scanned code opens the person's profile", () => {
  let shareLink = "";

  before(async () => {
    await $('[data-testid="welcome-create-account"]').click();
    await $('[data-testid="create-profile-name"]').setValue("Person Check 189");
    await $('[data-testid="create-profile-continue"]').click();
    // Publishing the account can take a while on public relays.
    await $('[data-testid="tab-settings"]').waitForDisplayed({ timeout: 90_000 });
  });

  it("shows name and key for an opened link, with Add to contacts and Message", async () => {
    await open(`${LINK}#${TOKEN}`);
    await $('[data-testid="person-name"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-name"]')).toHaveText(/\S/);
    await expect($('[data-testid="person-key"]')).toHaveText(KEY_HEX);
    await expect($('[data-testid="person-message"]')).toBeEnabled();
    await expect($('[data-testid="person-add"]')).toBeEnabled();
    await expect($('[data-testid="person-note"]')).toHaveText(/^Message sends .+ an invitation\. Adding them/);
    await screenshots("person");
  });

  it("adds the person without a chat", async () => {
    await $('[data-testid="person-add"]').click();
    await $('[data-testid="person-saved"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-add"]')).not.toBeExisting();
    await expect($('[data-testid="person-message"]')).toBeEnabled();
    await screenshots("in-contacts");
    await $('[data-testid="header-leading"]').click();

    // New chat lists them.
    await $('[data-testid="chats-new-chat"]').click();
    await expect($('[data-testid="new-chat-contacts"]')).toBeDisplayed();
    await screenshots("new-chat-contacts");
  });

  it("shows a scanned code's person, already a contact", async () => {
    await $('[data-testid="new-chat-scan"]').click();
    await scan(`marmot://profile/${NPUB}`);
    await $('[data-testid="person-saved"]').waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="person-key"]')).toHaveText(KEY_HEX);
    await expect($('[data-testid="person-add"]')).not.toBeExisting();
    await $('[data-testid="header-leading"]').click();
    await expect($('[data-testid="new-chat-scan"]')).toBeDisplayed();
    await $('[data-testid="header-leading"]').click();
  });

  it("leads from the user's own link to their profile", async () => {
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-profile"]').click();
    shareLink = `https://on.peoples.chat/${await $('[data-testid="profile-npub"]').getText()}`;
    await $('[data-testid="header-leading"]').click();

    await open(shareLink);
    await $('[data-testid="person-own"]').waitForDisplayed({ timeout: 30_000 });
    await screenshots("own-link");
    await $('[data-testid="person-own-profile"]').click();
    await expect($('[data-testid="profile-npub"]')).toBeDisplayed();
    await $('[data-testid="header-leading"]').click();
  });

  // The data folder is shared by every spec in a run: leave it without an account, as found.
  after(async () => {
    await $('[data-testid="settings-account"]').click();
    await $('[data-testid="account-delete"]').click();
    await $('[data-testid="account-delete-confirm"]').click();
    await $('[data-testid="welcome-screen"]').waitForDisplayed({ timeout: 60_000 });
  });
});
