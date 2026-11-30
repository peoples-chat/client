// #175: a new account on the default relays uses White Noise's relays and the project's own, and
// no longer relay.damus.io. Settings → Privacy → Relays and servers shows them. The account is
// throwaway: the spec deletes it at the end, so it doesn't stay on public relays.
import { mkdirSync } from "node:fs";
import { $, $$, browser, expect } from "@wdio/globals";

mkdirSync("evidence/175", { recursive: true });

const ACCOUNT_RELAYS = [
  "relay.peoples.chat",
  "relay.us.whitenoise.chat",
  "relay.eu.whitenoise.chat",
  "nos.lol",
  "relay.primal.net",
  "whitenoise.nostrdev.com",
];

/** One step back, as the browser's back button: the navigator follows history (Navigator.tsx). */
async function back() {
  await browser.execute(() => history.back());
}

describe("issue 175: White Noise's relays, plus relay.peoples.chat", () => {
  it("are a new account's relays, without relay.damus.io", async () => {
    await $('[data-testid="welcome-create-account"]').click();
    await $('[data-testid="create-profile-name"]').setValue("Relay Check 175");
    await $('[data-testid="create-profile-continue"]').click();

    // Publishing the account can take a while on public relays.
    await $('[data-testid="tab-settings"]').waitForDisplayed({ timeout: 90_000 });
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-privacy"]').click();
    await $('[data-testid="privacy-relays"]').click();
    await expect($('[data-testid="relays-screen"]')).toBeDisplayed();

    for (const relay of ACCOUNT_RELAYS) {
      await $(`[data-testid="relay-${relay}"]`).waitForDisplayed({ timeout: 30_000 });
    }
    await expect($('[data-testid="relay-relay.damus.io"]')).not.toBeExisting();
    const rows = await $$('[data-testid="relays-screen"] [data-testid^="relay-"]');
    const shown = new Set<string>();
    for (const row of rows) {
      const id = (await row.getAttribute("data-testid")) ?? "";
      if (!id.endsWith("-label") && !id.endsWith("-description")) shown.add(id.slice("relay-".length));
    }
    expect([...shown].sort()).toEqual([...ACCOUNT_RELAYS].sort());

    await browser.saveScreenshot("evidence/175/relays-and-servers.png");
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
