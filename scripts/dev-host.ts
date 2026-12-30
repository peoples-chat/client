// SPDX-License-Identifier: AGPL-3.0-only
// `npm run dev:host`: the app in a plain browser against the dev host, which is the real Rust core in a program of its
// own (docs/core-split/dev-host.md). Builds the dev host, starts it on a free port of this machine, then starts Vite
// with that port built in. `node scripts/dev-host.ts [--port <n>]`: the port is Vite's, as for `npm run dev`.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { choosePort, takePort } from "./dev.ts";

const root = join(import.meta.dirname, "..");
const withTools = join(root, "scripts/with-tools.ts");
/** What the program says once it listens (core/crates/devhost/src/host/mod.rs), before its address. */
export const LISTENING = "pc-devhost: listening on http://127.0.0.1:";

/** The profile the dev host is built with: its dependencies optimized (src-tauri/Cargo.toml, `[profile.host]`). */
export const PROFILE = "host";

/** The dev host is behind the crate's feature `host`: a plain build of the workspace, which a release is, has none. */
export const buildArguments = [
  "build",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "-p",
  "pc-devhost",
  "--features",
  "host",
  "--profile",
  PROFILE,
];

/** Where the build puts the program: Cargo names a profile's folder after it. */
export const hostProgram = join(root, "src-tauri/target", PROFILE, process.platform === "win32" ? "pc-devhost.exe" : "pc-devhost");

/** Builds the dev host. The path of its program. */
export function buildHost(): string {
  const { status, error } = spawnSync(process.execPath, [withTools, "cargo", ...buildArguments], { cwd: root, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) throw new Error("the dev host did not build");
  return hostProgram;
}

/** The port in the line the dev host prints when it listens, or null for any other line. */
export function listeningPort(line: string): number | null {
  if (!line.startsWith(LISTENING)) return null;
  const port = Number(line.slice(LISTENING.length).trim());
  return Number.isInteger(port) && port > 0 ? port : null;
}

export interface RunningHost {
  port: number;
  stop(): void;
}

/** What the program is started with: a free port, and it ends when its standard input closes. */
export const hostArguments = ["--port", "0", "--until-input-closes"];

/**
 * Starts the program and waits until it listens. It holds the other end of the program's standard input: the dev host
 * ends when that closes, which is at `stop()` and also when this process ends in any other way. So no dev host is left
 * running, and it removes its worlds' folders, which a signal would not let it do.
 */
export function startHost(program: string): Promise<RunningHost> {
  const child: ChildProcess = spawn(program, hostArguments, { stdio: ["pipe", "pipe", "inherit"] });
  return new Promise((started, failed) => {
    child.once("error", failed);
    child.once("exit", (code) => failed(new Error(`the dev host ended before it listened (${code})`)));
    createInterface({ input: child.stdout as NonNullable<ChildProcess["stdout"]> }).on("line", (line) => {
      const port = listeningPort(line);
      if (port !== null) started({ port, stop: () => void child.stdin?.end() });
      else console.log(line);
    });
  });
}

async function main() {
  const { port: asked } = takePort(process.argv.slice(2));
  const port = choosePort(asked, process.env);
  const host = await startHost(buildHost());
  console.log(`dev host: http://127.0.0.1:${host.port}   app: http://localhost:${port}`);
  const vite = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--port", String(port), "--strictPort"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, VITE_DEV_HOST: String(host.port) },
  });
  const end = () => {
    host.stop();
    vite.kill();
  };
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  vite.once("exit", (code) => {
    host.stop();
    process.exit(code ?? 0);
  });
}

if (process.argv[1] === import.meta.filename) await main();
