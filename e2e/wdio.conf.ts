// Desktop end-to-end tests: WebdriverIO drives the real macOS app through the WebDriver server
// that `--features e2e` builds into it (macOS has no WKWebView driver of its own).
// Run with `pnpm e2e`, which builds the app first. Specs: e2e/*.spec.ts, named after their issue.
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SevereServiceError } from "webdriverio";
import { freePort, notOurApp } from "./app-port.ts";

const root = resolve(import.meta.dirname, "..");
const app = join(root, "target", "debug", "peoples-chat");

// Each spec file's worker loads this file too, and inherits the run's choices.
if (!process.env.WDIO_WORKER_ID) {
  // Every run starts without an account and never touches the app's real data (see bridge.rs).
  process.env.PEOPLES_CHAT_E2E_DATA_DIR = mkdtempSync(join(tmpdir(), "peoples-chat-e2e-"));
  // Every run has a port of its own, so runs at the same time never share an app (#194). The
  // service and the app's WebDriver server both read it here.
  process.env.TAURI_WEBDRIVER_PORT = String(await freePort());
}
mkdirSync(join(root, "evidence"), { recursive: true });

export const config: WebdriverIO.Config = {
  runner: "local",
  specs: [join(root, "e2e", "**", "*.spec.ts")],
  maxInstances: 1,
  services: [["@wdio/tauri-service", { appBinaryPath: app, driverProvider: "embedded" }]],
  capabilities: [{ browserName: "tauri", "tauri:options": { application: app } } as WebdriverIO.Capabilities],
  framework: "mocha",
  reporters: ["spec"],
  logLevel: "warn",
  waitforTimeout: 15_000,
  mochaOpts: { ui: "bdd", timeout: 120_000 },
  // Before each spec file: stops the run if the app to be driven isn't the one it started.
  onWorkerStart: () => {
    const problem = notOurApp(Number(process.env.TAURI_WEBDRIVER_PORT), process.pid);
    if (problem) throw new SevereServiceError(problem);
  },
};
