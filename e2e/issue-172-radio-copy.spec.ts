// Issue #172: what the app changes on a radio, on Settings → Radio and Pair a radio. Runs against
// the real core, and pairs nothing.
import { mkdirSync } from "node:fs";
import { $, browser, expect } from "@wdio/globals";
import { headerBack } from "./back.ts";

const EVIDENCE = "evidence/172";

describe("issue #172: what the app changes on a radio", () => {
  before(async () => {
    mkdirSync(EVIDENCE, { recursive: true });
    await $('[data-testid="welcome-create-account"]').click();
    await $('[data-testid="create-profile-name"]').setValue("Emil Dahl");
    await $('[data-testid="create-profile-continue"]').click();
    await expect($('[data-testid="tab-settings"]')).toBeDisplayed();
  });

  it("says it on Settings → Radio and on Pair a radio", async () => {
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-radioSettings"]').click();
    const settings = $('[data-testid="radio-changes"]');
    await expect(settings).toHaveText(expect.stringContaining("never changes your radio's settings"));
    await expect(settings).toHaveText(expect.stringContaining("add your contacts' radios"));
    await browser.saveScreenshot(`${EVIDENCE}/radio-settings.png`);

    await $('[data-testid="radio-pair"]').click();
    const pairing = $('[data-testid="pair-radio-changes"]');
    await expect(pairing).toHaveText(expect.stringContaining("never changes your radio's settings"));
    await expect(pairing).toHaveText(expect.stringContaining("add your contacts' radios"));
    await browser.saveScreenshot(`${EVIDENCE}/pair-radio.png`);
    for (let i = 0; i < 3; i++) await headerBack();
  });

  // The data folder is shared by every spec in a run: leave it without an account, as found.
  after(async () => {
    await $('[data-testid="tab-settings"]').click();
    await $('[data-testid="settings-account"]').click();
    await $('[data-testid="account-delete"]').click();
    await $('[data-testid="account-delete-confirm"]').click();
    await expect($('[data-testid="welcome-screen"]')).toBeDisplayed({ wait: 30_000 });
  });
});
