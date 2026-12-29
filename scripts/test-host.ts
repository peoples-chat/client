// SPDX-License-Identifier: AGPL-3.0-only
// `npm run test:host`: Playwright against the dev host, which the tests' setup builds and starts (tests/host/setup.ts).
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
playwright("test", "--config", "playwright.host.config.ts", ...process.argv.slice(2));
