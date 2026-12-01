// SPDX-License-Identifier: AGPL-3.0-only
// `npm run test:browser`: Playwright against the fake back end, with the system Chrome when it is there. In CI, or without
// Chrome, it installs Playwright's own Chromium first (a no-op when it is installed).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { systemChrome } from "../playwright.config.ts";

// Not through npx: Windows can start node itself without a shell.
const cli = join(import.meta.dirname, "../node_modules/@playwright/test/cli.js");

function playwright(...args: string[]) {
  const { status, error } = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

if (!systemChrome) playwright("install", "chromium", "--only-shell");
playwright("test", ...process.argv.slice(2));
