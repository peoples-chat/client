// SPDX-License-Identifier: AGPL-3.0-only
// `npm run test:e2e`: the end-to-end tests, two apps over a relay on this machine (docs/e2e.md). Builds the front end, the
// app with its test bridge (a debug build with the feature `e2e`) and the relay, then runs Playwright with
// playwright.e2e.config.ts. Arguments go to Playwright, as in `npm run test:e2e -- --repeat-each 5`.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { systemChrome } from "../playwright.config.ts";

const root = join(import.meta.dirname, "..");
const manifest = join(root, "src-tauri/Cargo.toml");

// The hub serves the bridge's TypeScript with `stripTypeScriptTypes`, which Node 24 calls experimental at each use.
const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --disable-warning=ExperimentalWarning`.trim() };

function run(command: string, ...args: string[]) {
  console.log(`test:e2e: ${[command, ...args].join(" ")}`);
  const { status, error } = spawnSync(command, args, { cwd: root, stdio: "inherit", env });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

const node = process.execPath;
const tools = join(root, "scripts/with-tools.ts");
const playwright = join(root, "node_modules/@playwright/test/cli.js");

// The Odin compiler MDK needs, into .tools/: a clean checkout has none. Does nothing when it is there.
run("bash", join(root, "scripts/setup.sh"));
// The same front end as a release (`vite build`), into dist/.
run(node, join(root, "node_modules/vite/bin/vite.js"), "build", "--logLevel", "warn");
// The app as `npm run dev:desktop` builds it, with the bridge.
run(node, tools, "cargo", "build", "--manifest-path", manifest, "--features", "e2e", "--bin", "peoples-chat");
// The relay, an example of the tests' kit (core/crates/testkit): apart, since it builds the test-only dependencies.
run(node, tools, "cargo", "build", "--manifest-path", manifest, "-p", "pc-testkit", "--example", "relay");
if (!systemChrome) run(node, playwright, "install", "chromium", "--only-shell");
run(node, playwright, "test", "--config", join(root, "playwright.e2e.config.ts"), ...process.argv.slice(2));
