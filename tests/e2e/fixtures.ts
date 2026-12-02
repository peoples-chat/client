// SPDX-License-Identifier: AGPL-3.0-only
// What every end-to-end test gets: a relay of its own, and the apps `alice` and `bob`, each a real app (its Rust back end,
// its data and keys) with its front end in a Chromium page of its own. All of it ends with the test. See docs/e2e.md.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type Page, type TestInfo, test as base } from "@playwright/test";
import { App, Relay } from "./harness/processes.ts";

export interface Person {
  name: string;
  app: App;
  page: Page;
  /** A screenshot of this app's page into evidence/922/, for the steps the task asks to see. */
  shot(step: string): Promise<void>;
}

const EVIDENCE = join(import.meta.dirname, "../../evidence/922");

export const test = base.extend<{ relay: Relay; alice: Person; bob: Person }>({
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
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(app.hub.url);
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
    await context.close();
    await app.stop();
  }
}
