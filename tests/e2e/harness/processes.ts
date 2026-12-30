// SPDX-License-Identifier: AGPL-3.0-only
// The relay and the apps of an end-to-end test: started on free ports with their data in temporary folders, and stopped
// with everything they started. An app is a dev host of its own, which is the real core in a program without the
// app's window (docs/core-split/dev-host.md), with one world on the test's relay. See docs/e2e.md.
import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { hostArguments, hostProgram, listeningPort } from "../../../scripts/dev-host.ts";

const ROOT = join(import.meta.dirname, "../../..");
const TARGET = process.env.CARGO_TARGET_DIR ?? join(ROOT, "src-tauri/target");
/** What `npm run test:e2e` builds first. */
export const BUILT = {
  host: hostProgram,
  relay: join(TARGET, "debug/examples", process.platform === "win32" ? "relay.exe" : "relay"),
};

const START_TIMEOUT_MS = 120_000;
const STOP_TIMEOUT_MS = 15_000;
/** The scenario of a world on the test's relay: one person, with no account yet, and nobody else. */
const SCENARIO = "alone";

/** A running program, in its own process group so that a stop reaches what it started. */
class Program {
  readonly exited: Promise<void>;

  constructor(readonly child: ChildProcess) {
    this.exited = new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("exit", () => done());
    });
  }

  /**
   * Ends the program. One that ends by itself when its standard input closes is first given that: a dev host then
   * closes its world's databases and removes its folders, which a signal would not let it do.
   */
  async stop() {
    if (this.child.stdin) this.child.stdin.end();
    else this.signal("SIGTERM");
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

/** Starts a program with its output in `log`. `input` keeps its standard input open, for one that ends when it closes. */
function launch(command: string, args: string[], env: NodeJS.ProcessEnv, log: string, input: "none" | "held" = "none"): Program {
  const output = createWriteStream(log);
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: [input === "held" ? "pipe" : "ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stderr?.pipe(output);
  child.stdout?.pipe(output);
  return new Program(child);
}

/** What a program says on a line of its output once it has started, or that it did not. */
async function started<T>(what: string, program: Program, log: string, read: (line: string) => T | null): Promise<T> {
  const found = new Promise<T>((found, failed) => {
    const lines = createInterface({ input: program.child.stdout as NonNullable<ChildProcess["stdout"]> });
    const timer = setTimeout(() => failed(new Error(`${what} did not start: see ${log}`)), START_TIMEOUT_MS);
    lines.on("line", (line) => {
      const value = read(line);
      if (value === null) return;
      clearTimeout(timer);
      found(value);
    });
    program.child.once("exit", (code) => failed(new Error(`${what} ended with ${code}: see ${log}`)));
    program.child.once("error", failed);
  });
  try {
    return await found;
  } catch (error) {
    await program.stop();
    throw error;
  }
}

/** The relay software, on a free port, its events in memory. */
export class Relay {
  private constructor(
    readonly url: string,
    private readonly program: Program,
  ) {}

  static async start(log: string): Promise<Relay> {
    const program = launch(BUILT.relay, ["0"], {}, log);
    const url = await started("the relay", program, log, (line) => /^PEOPLES_CHAT_RELAY=(\S+)$/.exec(line)?.[1] ?? null);
    return new Relay(url, program);
  }

  stop() {
    return this.program.stop();
  }
}

/** One installation of the app: a dev host of its own, with its own data and keys, on the test's relay. */
export class App {
  private constructor(
    readonly name: string,
    /** The port its dev host listens on. */
    readonly port: number,
    private readonly program: Program,
    private readonly data: string,
  ) {}

  /** Started, and listening for its page. */
  static async start(name: string, relay: Relay, log: string): Promise<App> {
    // Everything a dev host keeps is under the system's temporary folder: here, one of this app's own.
    const data = mkdtempSync(join(tmpdir(), `peoples-chat-e2e-${name}-`));
    const folders = { TMPDIR: data, TMP: data, TEMP: data };
    const program = launch(BUILT.host, [...hostArguments, "--relay", relay.url], folders, log, "held");
    try {
      const port = await started(`${name}'s app`, program, log, listeningPort);
      return new App(name, port, program, data);
    } catch (error) {
      rmSync(data, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * What a page's address needs to be this app's page: the front end then talks to this dev host, and makes its one
   * world there, which it names in its address, so that loading the page again is the same app.
   */
  get search(): string {
    return `?${new URLSearchParams({ host: String(this.port), scenario: SCENARIO })}`;
  }

  /** Ends the app and deletes its data. */
  async stop() {
    await this.program.stop();
    rmSync(this.data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
