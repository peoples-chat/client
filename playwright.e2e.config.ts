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
  // A scenario's steps wait for messages to cross the relay; one step can take seconds on a busy machine.
  timeout: 300_000,
  expect: { timeout: 30_000 },
  use: {
    channel: systemChrome ? "chrome" : undefined,
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  },
});
