// SPDX-License-Identifier: AGPL-3.0-only
// The browser tests that run the app against the dev host, which is the real Rust core (docs/core-split/dev-host.md):
// `npm run test:host`. They need a Rust build, so `npm run verify` and CI do not run them until the browser tests move
// to the dev host (docs/core-split/README.md, P3.5 to P3.7).
import { defineConfig } from "@playwright/test";
import { systemChrome } from "./playwright.config.ts";
import { both } from "./tests/host/both.ts";

// Beside the port of the tests against the fake, so that both can run from one folder.
const port = Number(process.env.PC_TEST_PORT ?? 1421) + 2;

export default defineConfig({
  testDir: "tests",
  // The tests of the dev host's own, and those of the fake that run against either back end.
  testMatch: ["host/*.spec.ts", ...both.map((file) => `browser/${file}`)],
  outputDir: ".factory/playwright-host",
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  // A world's cores do real work: an account is made of keys, and published on the world's relay.
  timeout: 180_000,
  expect: { timeout: 60_000 },
  globalSetup: "./tests/host/setup.ts",
  use: { baseURL: `http://localhost:${port}`, channel: systemChrome ? "chrome" : undefined, colorScheme: "light" },
  projects: [
    { name: "phone", use: { viewport: { width: 390, height: 844 } } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `node node_modules/vite/bin/vite.js --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
