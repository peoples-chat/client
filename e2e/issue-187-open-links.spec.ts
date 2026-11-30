// #187: on desktop, the shell hands links that open the app to the interface. The spec sends the
// event the deep-link plugin sends when the system opens a link: the test app is not a bundle, so
// macOS does not know its scheme. No account is made; each link opens the invited person's start.
import { mkdirSync } from "node:fs";
import { $, browser, expect } from "@wdio/globals";

mkdirSync("evidence/187", { recursive: true });

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";

/** The part of `window.__TAURI__` the spec uses; e2e builds have it (tauri.e2e.conf.json). */
type E2eWindow = {
  __TAURI__: {
    core: { invoke: (command: string) => Promise<unknown> };
    event: { emit: (event: string, payload: unknown) => Promise<void> };
  };
};

async function open(link: string) {
  await browser.execute(
    (url) => (window as unknown as E2eWindow).__TAURI__.event.emit("deep-link://new-url", [url]),
    link,
  );
}

describe("issue 187: links that open the desktop app", () => {
  it("lets the interface ask for the link that started the app", async () => {
    await $('[data-testid="welcome-screen"]').waitForDisplayed();
    const answer = await browser.execute(() =>
      (window as unknown as E2eWindow).__TAURI__.core.invoke("plugin:deep-link|get_current").then(
        (links) => ({ links }),
        (error) => ({ error: String(error) }),
      ),
    );
    expect(answer).toEqual({ links: null }); // Started without a link, and allowed to ask.
  });

  for (const [name, link] of [
    ["scheme", `peopleschat://${NPUB}`],
    ["web-link", `https://on.peoples.chat/${NPUB}`],
    ["older-link", `https://peoples.chat/i#${NPUB}`],
  ]) {
    it(`opens the link in the running app: ${name}`, async () => {
      await $('[data-testid="welcome-screen"]').waitForDisplayed();
      await open(link);
      await $('[data-testid="invited-start"]').waitForDisplayed();

      // The core read the link: the title names the person, or a stand-in without a profile.
      await browser.waitUntil(
        async () => / invited you$/.test(await $('[data-testid="invited-start-title"]').getText()),
        { timeout: 60_000, timeoutMsg: "the link was not read as a person's" },
      );
      await expect($('[data-testid="invited-start-unusable"]')).not.toBeExisting();
      await browser.saveScreenshot(`evidence/187/${name}.png`);

      await $('[data-testid="invited-start-decline"]').click();
    });
  }

  it("ends on the welcome screen", async () => {
    await $('[data-testid="welcome-screen"]').waitForDisplayed();
  });
});
