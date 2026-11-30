// Desktop end-to-end tests: WebdriverIO drives the real macOS app through the WebDriver server
// that `--features e2e` builds into it (macOS has no WKWebView driver of its own).
// Run with `pnpm e2e`, which builds the app first. Specs: e2e/*.spec.ts, named after their issue.
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

async function showFailure(result: { passed: boolean }) {
  if (result.passed) return;
  try {
    const state = await browser.execute(() => ({
      visibility: document.visibilityState,
      focus: document.hasFocus(),
      history: JSON.stringify(history.state),
      focused: document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName,
      slots: [...document.querySelectorAll<HTMLElement>(".screen-slot")].map((slot) => ({
        hidden: slot.hidden,
        testids: [...slot.querySelectorAll("[data-testid]")].slice(0, 12).map((el) => el.getAttribute("data-testid")),
      })),
    }));
    console.log("when it failed, the app showed:", JSON.stringify(state));
    await browser.saveScreenshot(join(root, "evidence", "e2e-failure.png"));
  } catch (error) {
    console.log("when it failed, the app didn't answer:", String(error));
  }
}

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
  // What the app showed when a test or a setup step failed: without it, a failure that doesn't come
  // back can't be explained (#194).
  afterTest: (_test, _context, result) => showFailure(result),
  afterHook: (_test, _context, result) => showFailure(result),
  // In each spec file's worker, which the run started, before it talks to the app: fails if the app
  // isn't the one the run started. An error thrown here is only logged, so the worker exits.
  beforeSession: () => {
    const problem = notOurApp(Number(process.env.TAURI_WEBDRIVER_PORT), process.ppid);
    if (!problem) return;
    console.error(problem);
    process.exit(1);
  },
};
