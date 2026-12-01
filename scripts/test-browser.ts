// SPDX-License-Identifier: AGPL-3.0-only
// `bun run test:browser`: Playwright against the fake back end, with the system Chrome when it is there. In CI, or without
// Chrome, it installs Playwright's own Chromium first (a no-op when it is installed).
import { systemChrome } from "../playwright.config";

function run(...command: string[]) {
  const result = Bun.spawnSync(command, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (!result.success) process.exit(result.exitCode || 1);
}

if (!systemChrome) run("bunx", "playwright", "install", "chromium", "--only-shell");
run("bunx", "playwright", "test", ...process.argv.slice(2));
