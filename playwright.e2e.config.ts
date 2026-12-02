// SPDX-License-Identifier: AGPL-3.0-only
// The end-to-end tests: two apps over a relay on this machine (docs/e2e.md). `npm run test:e2e` builds what they need
// and runs them; `npm run verify` does not.
import { defineConfig } from "@playwright/test";
import { systemChrome } from "./playwright.config.ts";

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: ".factory/e2e",
  forbidOnly: true,
  // Each test runs two apps and a relay: one test at a time.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: "list",
  // A scenario's steps wait for messages to cross the relay and MLS: seconds, and on a machine that is busy with other
  // work a minute. Every wait is for something the app shows, so patience costs nothing when it comes at once.
  timeout: 1_200_000,
  expect: { timeout: 120_000 },
  use: {
    channel: systemChrome ? "chrome" : undefined,
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    // A press on something that is not there fails here, and not at the end of the test.
    actionTimeout: 120_000,
  },
});
