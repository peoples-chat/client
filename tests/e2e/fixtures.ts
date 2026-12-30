// SPDX-License-Identifier: AGPL-3.0-only
// What every end-to-end test gets: a relay of its own, and the apps `alice`, `bob` and `carol`
// (started only for a test that asks for them), each the real core in a program of its own (a dev host, with its
// data and keys) with the front end in a Chromium page of its own. All of it ends with the test. See docs/e2e.md.
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type Page, type TestInfo, test as base } from "@playwright/test";
import { App, Relay } from "./harness/processes.ts";

export interface Person {
  name: string;
  app: App;
  page: Page;
  /** A screenshot of this app's page into evidence/923/. */
  shot(step: string): Promise<void>;
}

/** An app's start, and an account's setup: on a machine that is busy with other work, minutes. */
export const START_TIMEOUT_MS = 300_000;
const EVIDENCE = join(import.meta.dirname, "../../evidence/923");

export const test = base.extend<{ relay: Relay; alice: Person; bob: Person; carol: Person }>({
  relay: async ({}, use, testInfo) => {
    const relay = await Relay.start(testInfo.outputPath("relay.log"));
    try {
      await use(relay);
    } finally {
      await relay.stop();
    }
  },
  alice: async ({ relay, browser }, use, testInfo) => {
    await person("Alice", relay, browser, testInfo, use);
  },
  bob: async ({ relay, browser }, use, testInfo) => {
    await person("Bob", relay, browser, testInfo, use);
  },
  carol: async ({ relay, browser }, use, testInfo) => {
    await person("Carol", relay, browser, testInfo, use);
  },
});

export const expect = test.expect;

async function person(
  name: string,
  relay: Relay,
  browser: Browser,
  testInfo: TestInfo,
  use: (person: Person) => Promise<void>,
) {
  const app = await App.start(name.toLowerCase(), relay, testInfo.outputPath(`${name.toLowerCase()}.log`));
  // Copy puts text where the test can read it.
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  try {
    const page = await context.newPage();
    // What the front end said, beside the app's log: a failure of a step is logged there and nowhere else.
    const consoleLog = createWriteStream(testInfo.outputPath(`${name.toLowerCase()}-console.log`));
    const started = Date.now();
    page.on("console", (message) => {
      consoleLog.write(`${((Date.now() - started) / 1000).toFixed(1)}s ${message.type()}: ${message.text()}\n`);
    });
    page.on("pageerror", (error) => consoleLog.write(`${((Date.now() - started) / 1000).toFixed(1)}s pageerror: ${error.message}\n`));
    const served = testInfo.project.use.baseURL;
    if (!served) throw new Error("playwright.e2e.config.ts names no address for the front end");
    await page.goto(new URL(`/${app.search}`, served).href);
    // A new installation: the runtime starts, then Welcome. On a machine that is busy with other work this alone can
    // take a minute, which is not the test's to wait for.
    await page.getByTestId("welcome").waitFor({ timeout: START_TIMEOUT_MS });
    // Only the first of `--repeat-each` runs keeps screenshots: they would be the same.
    const shoot = testInfo.repeatEachIndex === 0 && testInfo.retry === 0;
    await use({
      name,
      app,
      page,
      shot: async (step) => {
        if (!shoot) return;
        mkdirSync(EVIDENCE, { recursive: true });
        await page.screenshot({ path: join(EVIDENCE, `${step}-${name.toLowerCase()}.png`) });
      },
    });
  } finally {
    // What each app showed when a test failed, beside its logs: the failure itself only says what one of them lacked.
    if (testInfo.status !== testInfo.expectedStatus) {
      for (const page of context.pages()) {
        const file = testInfo.outputPath(name.toLowerCase());
        await page.screenshot({ path: file + ".png" }).catch(() => {});
        await page.locator("body").ariaSnapshot().then((text) => writeFileSync(file + ".yml", text), () => {});
      }
    }
    await context.close();
    await app.stop();
  }
}
