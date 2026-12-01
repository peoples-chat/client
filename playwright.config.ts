// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// The system Chrome when it is there; otherwise, and always in CI, Playwright's own Chromium.
const chromes = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/opt/google/chrome/chrome"];
export const systemChrome = !process.env.CI && chromes.some((path) => existsSync(path));
const channel = systemChrome ? "chrome" : undefined;
const port = 1421;

const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
const schemes = ["light", "dark"] as const;

export default defineConfig({
  testDir: "tests/browser",
  outputDir: ".factory/playwright",
  forbidOnly: true,
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, channel },
  projects: Object.entries(sizes).flatMap(([size, viewport]) =>
    schemes.map((colorScheme) => ({
      name: `${size}-${colorScheme}`,
      use: { viewport, colorScheme },
    })),
  ),
  webServer: {
    command: `bunx vite --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
  },
});
