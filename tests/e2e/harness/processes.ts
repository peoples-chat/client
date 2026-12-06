// SPDX-License-Identifier: AGPL-3.0-only
// The relay and the apps of an end-to-end test: started on free ports with their data in temporary folders, and stopped
// with everything they started. See docs/e2e.md.
import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Hub } from "./hub.ts";

const ROOT = join(import.meta.dirname, "../../..");
const TARGET = process.env.CARGO_TARGET_DIR ?? join(ROOT, "src-tauri/target");
/** What `npm run test:e2e` builds first. */
export const BUILT = {
  app: join(TARGET, "debug", process.platform === "win32" ? "peoples-chat.exe" : "peoples-chat"),
  relay: join(TARGET, "debug/examples", process.platform === "win32" ? "relay.exe" : "relay"),
  frontEnd: join(ROOT, "dist"),
};

const START_TIMEOUT_MS = 120_000;
const STOP_TIMEOUT_MS = 15_000;
/** A call unanswered this long: the app is sampled. Its steps' waits are two and five minutes. */
const STALL_MS = 45_000;

/** A running program, in its own process group so that a stop reaches what it started (the web view's processes). */
class Program {
  readonly exited: Promise<void>;

  constructor(readonly child: ChildProcess) {
    this.exited = new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("exit", () => done());
    });
  }

  async stop() {
    this.signal("SIGTERM");
    const ended = await Promise.race([this.exited.then(() => true), sleep(STOP_TIMEOUT_MS).then(() => false)]);
    if (!ended) {
      this.signal("SIGKILL");
      await this.exited;
    }
  }

  private signal(signal: NodeJS.Signals) {
    const pid = this.child.pid;
    if (!pid || this.child.exitCode !== null || this.child.signalCode !== null) return;
    try {
      if (process.platform === "win32") this.child.kill(signal);
      else process.kill(-pid, signal);
    } catch {
      // Gone already.
    }
  }
}

function sleep(ms: number) {
  return new Promise((done) => setTimeout(done, ms));
}

function launch(command: string, args: string[], env: NodeJS.ProcessEnv, log: string): Program {
  const output = createWriteStream(log);
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stderr?.pipe(output);
  child.stdout?.pipe(output);
  return new Program(child);
}

/** The relay software, on a free port, its events in memory. */
export class Relay {
  private constructor(
    readonly url: string,
    private readonly program: Program,
  ) {}

  static async start(log: string): Promise<Relay> {
    const program = launch(BUILT.relay, ["0"], {}, log);
    const started = new Promise<string>((found, failed) => {
      const lines = createInterface({ input: program.child.stdout! });
      const timer = setTimeout(() => failed(new Error("the relay did not start")), START_TIMEOUT_MS);
      lines.on("line", (line) => {
        const match = /^PEOPLES_CHAT_RELAY=(\S+)$/.exec(line);
        if (match?.[1]) {
          clearTimeout(timer);
          found(match[1]);
        }
      });
      program.child.once("exit", (code) => failed(new Error(`the relay ended with ${code}: see ${log}`)));
      program.child.once("error", failed);
    });
    try {
      return new Relay(await started, program);
    } catch (error) {
      await program.stop();
      throw error;
    }
  }

  stop() {
    return this.program.stop();
  }
}

/**
 * What the app is started with. macOS slows an app without a window on the screen down ("App Nap") until each of its
 * calls takes many seconds, and the tests' apps have none. The argument is a default of Cocoa for this one process;
 * nothing is written anywhere.
 */
export function appArguments(platform: NodeJS.Platform): string[] {
  return platform === "darwin" ? ["-NSAppSleepDisabled", "YES"] : [];
}

/** One installation of the app: its process, its own data and keys, and its hub. */
export class App {
  private constructor(
    readonly name: string,
    readonly hub: Hub,
    private readonly program: Program,
    private readonly data: string,
  ) {}

  /** Started and its hidden web view connected to the hub. */
  static async start(name: string, relay: Relay, log: string): Promise<App> {
    // What happened to the calls between the two pages, beside the app's log.
    const bridgeLog = createWriteStream(log.replace(/\.log$/, "-bridge.log"));
    const hub = await Hub.start(BUILT.frontEnd, (line) => bridgeLog.write(`${line}\n`));
    const data = mkdtempSync(join(tmpdir(), `peoples-chat-e2e-${name}-`));
    const program = launch(
      BUILT.app,
      appArguments(process.platform),
      { PEOPLES_CHAT_E2E: hub.url, PEOPLES_CHAT_E2E_DATA: data, PEOPLES_CHAT_RELAY: relay.url },
      log,
    );
    const app = new App(name, hub, program, data);
    // An app that stops answering: what each of its threads is doing then, beside its log (macOS's `sample`).
    let samples = 0;
    hub.watchStalls(STALL_MS, () => {
      const pid = program.child.pid;
      if (process.platform !== "darwin" || !pid) return;
      samples += 1;
      const file = log.replace(/\.log$/, `-stall-${samples}.txt`);
      spawn("/usr/bin/sample", [String(pid), "5", "-file", file], { stdio: "ignore" }).on("error", () => {});
    });
    const ended = program.exited.then(() => {
      throw new Error(`${name}: the app ended at its start: see ${log}`);
    });
    // Only the start waits for it; an end after that is the test's to see.
    ended.catch(() => {});
    try {
      await Promise.race([hub.waitForHost(START_TIMEOUT_MS), ended]);
    } catch (error) {
      await app.stop();
      throw error;
    }
    return app;
  }

  /** Ends the app, then its hub, and deletes its data. */
  async stop() {
    await this.program.stop();
    await this.hub.close();
    // The web view's processes may outlive the app for a moment and keep writing.
    rmSync(this.data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
