// #186: Settings → Privacy → Relays and servers shows a new account's account relays and inbox
// relays as two lists, each with what it is for. The account is throwaway: the spec deletes it at
// the end, so it doesn't stay on public relays.
import { mkdirSync } from "node:fs";
import { $, $$, browser, expect } from "@wdio/globals";

const EVIDENCE = "evidence/186";
mkdirSync(EVIDENCE, { recursive: true });

const ACCOUNT = [
  "relay.peoples.chat",
  "relay.us.whitenoise.chat",
  "relay.eu.whitenoise.chat",
  "nos.lol",
  "relay.primal.net",
  "whitenoise.nostrdev.com",
];
const INBOX = ["relay.peoples.chat", "relay.us.whitenoise.chat", "relay.eu.whitenoise.chat"];

/** One step back, as the browser's back button: the navigator follows history (Navigator.tsx). */
async function back() {
  await browser.execute(() => history.back());
}

/** The relays whose rows have a test id starting with `prefix`, in order. */
async function rows(prefix: string): Promise<string[]> {
  const ids: string[] = [];
  for (const row of await $$(`[data-testid="relays-screen"] [data-testid^="${prefix}"]`)) {
    const id = (await row.getAttribute("data-testid")) ?? "";
    if (!id.endsWith("-label") && !id.endsWith("-description")) ids.push(id.slice(prefix.length));
  }
  return ids;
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

describe("issue 186: account relays and inbox relays", () => {
  it("are two lists, with who runs each relay and whether it can be reached", async () => {
    await $('[data-testid="welcome-create-account"]').click();
    await $('[data-testid="create-profile-name"]').setValue("Relay Check 186");
    await $('[data-testid="create-profile-continue"]').click();

    // Publishing the account can take a while on public relays.
    await $('[data-testid="tab-settings"]').waitForDisplayed({ timeout: 90_000 });
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-privacy"]').click();
    await $('[data-testid="privacy-relays"]').click();
    await $('[data-testid="inbox-relay-relay.peoples.chat"]').waitForExist({ timeout: 30_000 });

    expect((await rows("relay-")).sort()).toEqual([...ACCOUNT].sort());
    expect((await rows("inbox-relay-")).sort()).toEqual([...INBOX].sort());
    for (const prefix of ["relay-", "inbox-relay-"]) {
      // Connected or not depends on the public relays; that it says which doesn't.
      const status = /\. (Connected|Connecting|Not reachable)$/;
      for (const relay of prefix === "relay-" ? ACCOUNT : INBOX) {
        const text = await $(`[data-testid="${prefix}${relay}-description"]`).getText();
        expect(text).toMatch(status);
        expect(text.startsWith("Run by peoples.chat.")).toBe(relay === "relay.peoples.chat");
      }
    }
  });

  it("say what they are for", async () => {
    await expect($('[data-testid="relays-account-purpose"]')).toHaveText(
      "Other people find your profile on these relays. Chats you start send their messages through them.",
    );
    await expect($('[data-testid="relays-inbox-purpose"]')).toHaveText(
      "People send you invitations to new chats on these relays. A relay can be in both lists.",
    );
    // Time for the connections to open, for the screenshots only.
    await browser.pause(5_000);
    await screenshots("account-relays");
    await $('[data-testid="relays-inbox"]').scrollIntoView({ block: "center" });
    await screenshots("inbox-relays");
  });

  it("deletes the throwaway account again", async () => {
    await back(); // Privacy
    await back(); // Settings
    await $('[data-testid="settings-account"]').waitForDisplayed();
    await $('[data-testid="settings-account"]').click();
    await $('[data-testid="account-delete"]').click();
    await $('[data-testid="account-delete-confirm"]').click();
    await $('[data-testid="welcome-screen"]').waitForDisplayed({ timeout: 60_000 });
  });
});
