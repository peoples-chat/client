// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// The system Chrome when it is there; otherwise, and always in CI, Playwright's own Chromium.
const chromes = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/opt/google/chrome/chrome"];
export const systemChrome = !process.env.CI && chromes.some((path) => existsSync(path));
const channel = systemChrome ? "chrome" : undefined;
// Several checkouts on one Mac test at the same time, each on its own port.
const port = Number(process.env.PC_TEST_PORT ?? 1421);

const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
const schemes = ["light", "dark"] as const;

export default defineConfig({
  testDir: "tests/browser",
  outputDir: ".factory/playwright",
  forbidOnly: true,
  workers: process.env.PC_TEST_WORKERS ? Number(process.env.PC_TEST_WORKERS) : undefined,
  // The local factory sets 1: several agents share one Mac, and a test that fails once under load would cost a whole run.
  retries: Number(process.env.PC_TEST_RETRIES ?? 0),
  reporter: "list",
  // Several agents build and test on one Mac: the defaults (30, 5 and 60 seconds) are not always enough. A check still
  // ends as soon as it holds, so this only makes a real failure slower.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { baseURL: `http://localhost:${port}`, channel },
  projects: Object.entries(sizes).flatMap(([size, viewport]) =>
    schemes.map((colorScheme) => ({
      name: `${size}-${colorScheme}`,
      use: { viewport, colorScheme },
    })),
  ),
  webServer: {
    // On its own port: --bypass-lock keeps Vite from refusing while `npm run dev` serves the app from this folder.
    command: `node node_modules/vite/bin/vite.js --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
