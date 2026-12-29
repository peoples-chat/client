// SPDX-License-Identifier: AGPL-3.0-only
// Runs the app with live reload: `node scripts/dev.ts web|desktop|ios|android [device] [--port <n>] [--relay <address>] [-- arguments for tauri]`.
// It checks the tools, chooses a device and a port, and starts `tauri … dev` through with-tools.ts, or Vite alone for `web`.
// See docs/development.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/** A problem the developer can solve. Only its text is shown. */
export class DevError extends Error {}

/** What the checks ask this computer, so that tests can answer. */
export interface System {
  platform: string;
  arch: string;
  home: string;
  root: string;
  env: Record<string, string | undefined>;
  exists(path: string): boolean;
  read(path: string): string;
  which(program: string): boolean;
  /** The program's output, or null when it is missing or failed. */
  run(program: string, args: string[]): string | null;
  portFree(port: number): Promise<boolean>;
}

export interface Plan {
  command: string[];
  env: Record<string, string>;
  note: string;
}

// The port of the Vite server

/** As before this option, and as a person's `npm run dev` stays. */
export const defaultPort = 1420;
/** Added to the factory's `PC_TEST_PORT` (14000 and the task's number), so each worker's dev server has a port of its own. */
export const testPortOffset = 10000;
export const portVariable = "PC_DEV_PORT";

function validPort(text: string, origin: string): number {
  const number = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
  if (!(number >= 1024 && number <= 65535)) throw new DevError(`${origin}: "${text}" is not a port from 1024 to 65535.`);
  return number;
}

/** `--port`, else `PC_DEV_PORT`, else `PC_TEST_PORT` + 10000 (the factory's workers), else 1420. */
export function choosePort(option: string | undefined, env: Record<string, string | undefined>): number {
  if (option !== undefined) return validPort(option, "--port");
  const setting = env[portVariable];
  if (setting) return validPort(setting, portVariable);
  const test = env.PC_TEST_PORT;
  if (test) {
    const derived = validPort(test, "PC_TEST_PORT") + testPortOffset;
    if (derived > 65535) throw new DevError(`PC_TEST_PORT ${test} leaves no port ${testPortOffset} above it. Set ${portVariable}.`);
    return derived;
  }
  return defaultPort;
}

/** Takes `--port <n>` or `--port=<n>` out of the arguments, wherever it is. */
export function takePort(args: string[]): { port?: string; rest: string[] } {
  const rest: string[] = [];
  let port: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--") {
      // Cargo's arguments, after Tauri's.
      rest.push(...args.slice(index));
      break;
    }
    if (arg !== "--port" && !arg.startsWith("--port=")) {
      rest.push(arg);
      continue;
    }
    const value = arg === "--port" ? args[(index += 1)] : arg.slice("--port=".length);
    if (value === undefined || value === "" || value.startsWith("-")) throw new DevError("--port needs a number, as in --port 1430.");
    if (port !== undefined) throw new DevError("--port: one port at a time.");
    port = value;
  }
  return { port, rest };
}

/** The name and path lsof gives for each of the files it lists with `-Fn`, such as `cwd`, first one first. */
function lsofFiles(output: string): [string, string][] {
  const files: [string, string][] = [];
  let descriptor: string | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("f")) descriptor = line.slice(1);
    else if (line.startsWith("n") && descriptor !== undefined) {
      files.push([descriptor, line.slice(1)]);
      descriptor = undefined;
    }
  }
  return files;
}

/** The last part of a path: `node` for `/usr/local/bin/node`. */
const lastPart = (path: string | undefined) => path?.split(/[/\\]/).pop() || undefined;

/**
 * The program a process runs, named after its executable: on Linux the target of `/proc/<pid>/exe`, else (and on macOS)
 * the first word of its command line, `ps -p <pid> -o args=`. Both work for any process of the same user. Not lsof's
 * command name: on Linux that is /proc/<pid>/comm, the name of the main thread, which Node calls `MainThread`; nor its
 * `txt` file, which lsof on GitHub's Linux runner did not give (#451, #462).
 */
function programOf(system: System, pid: string): string | undefined {
  const executable = system.run("readlink", [`/proc/${pid}/exe`])?.trim().replace(/ \(deleted\)$/, "");
  if (lastPart(executable)) return lastPart(executable);
  return lastPart(system.run("ps", ["-p", pid, "-o", "args="])?.trim().split(/\s+/)[0]);
}

/**
 * The working folder of a process: on Linux the target of `/proc/<pid>/cwd`, else (and on macOS) lsof's `cwd` file,
 * which lsof on GitHub's Linux runner did not give (#470), as it did not give the executable (#462).
 */
function folderOf(system: System, pid: string): string | undefined {
  const linked = system.run("readlink", [`/proc/${pid}/cwd`])?.trim().replace(/ \(deleted\)$/, "");
  if (linked) return linked;
  const files = lsofFiles(system.run("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"]) ?? "");
  return files.find(([descriptor]) => descriptor === "cwd")?.[1] || undefined;
}

/**
 * What listens on the port: "node (pid 4242) in /path/to/checkout", or undefined when it cannot tell. The process comes
 * from `lsof`; the program from {@link programOf}, with lsof's command name as the last resort; the folder from
 * {@link folderOf}, and is left out when neither source gives it.
 */
export function portHolder(system: System, port: number): string | undefined {
  const listening = system.run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"]);
  const pid = /^p(\d+)$/m.exec(listening ?? "")?.[1];
  if (!pid) return undefined;
  const program = programOf(system, pid) || /^c(.+)$/m.exec(listening ?? "")?.[1] || "a program";
  const folder = folderOf(system, pid);
  return `${program} (pid ${pid})${folder ? ` in ${folder}` : ""}`;
}

/** Vite would fail deep inside, and Tauri would show whatever answers there, such as the front end of another checkout. */
export async function checkPort(system: System, port: number) {
  if (await system.portFree(port)) return;
  const holder = portHolder(system, port);
  throw new DevError(
    `port ${port} is in use${holder ? ` by ${holder}` : ""}, probably another \`npm run dev\`. Stop that one, or choose another port: --port <n>, or ${portVariable}.`,
  );
}

/** Tauri's own option for its configuration, so that it loads the page from the port Vite listens on. */
export const devUrlConfig = (port: number) => ["--config", JSON.stringify({ build: { devUrl: `http://localhost:${port}` } })];

// iOS

export interface Simulator {
  name: string;
  udid: string;
  booted: boolean;
  version: [number, number];
}

const minimumIos = 18;

/** The simulators the app runs on, newest system first, from `xcrun simctl list devices available --json`. */
export function parseSimulators(json: string): Simulator[] {
  const devices: Record<string, { name: string; udid: string; state: string }[]> = JSON.parse(json).devices;
  return Object.entries(devices)
    .flatMap(([runtime, list]) => {
      const version = /\.iOS-(\d+)-(\d+)/.exec(runtime);
      if (!version || Number(version[1]) < minimumIos) return [];
      return list.map(({ name, udid, state }) => ({
        name,
        udid,
        booted: state === "Booted",
        version: [Number(version[1]), Number(version[2])] as [number, number],
      }));
    })
    .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1]);
}

const describeSimulator = ({ name, version }: Simulator) => `${name} (iOS ${version.join(".")})`;

/** A plain number, or Pro. Not the foldables, Air, Plus, Pro Max, e, mini and SE. */
const ordinary = ({ name }: Simulator) => /^iPhone \d+( Pro)?$/.test(name);

/** The one named; else the setting's; else an iPhone that is running; else an ordinary one with the newest iOS; else any. */
export function chooseSimulator(simulators: Simulator[], named?: string, setting?: string): Simulator {
  const wanted = named || setting;
  if (wanted) {
    const same = (text: string) => text.toLowerCase() === wanted.toLowerCase();
    const matches = simulators.filter(({ name, udid }) => same(name) || same(udid));
    const found = matches.find(({ booted }) => booted) ?? matches[0];
    if (found) return found;
    const known = [...new Set(simulators.map(({ name }) => name))].map((name) => `  ${name}`).join("\n");
    const origin = named ? "" : " (PC_IOS_SIMULATOR)";
    throw new DevError(`no iOS ${minimumIos} or later simulator is called "${wanted}"${origin}. ${known ? `There are:\n${known}` : "There is none at all."}`);
  }
  const phones = simulators.filter(({ name }) => name.startsWith("iPhone"));
  const found = phones.find(({ booted }) => booted) ?? phones.find(ordinary) ?? phones[0];
  if (!found) {
    throw new DevError(`no iPhone simulator with iOS ${minimumIos} or later. Install one: Xcode > Settings > Components, or \`xcodebuild -downloadPlatform iOS\`.`);
  }
  return found;
}

// Android

export interface AndroidDevice {
  serial: string;
  state: string;
  model: string;
}

/** From `adb devices -l`. */
export function parseAdbDevices(text: string): AndroidDevice[] {
  return text.split("\n").flatMap((line) => {
    const match = /^(\S+)\s+(device|offline|unauthorized|no permissions)\b(.*)$/.exec(line.trim());
    if (!match) return [];
    const [, serial = "", state = "", rest = ""] = match;
    return [{ serial, state, model: /model:(\S+)/.exec(rest)?.[1]?.replaceAll("_", " ") ?? serial }];
  });
}

/** From `emulator -list-avds`, which may print other lines too. */
export function parseAvds(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => /^[\w.-]+$/.test(line));
}

/** The name to give Tauri, which looks it up itself; undefined when it can only be the one connected. */
export function chooseAndroid(devices: AndroidDevice[], avds: string[], wanted?: string): string | undefined {
  if (wanted) return wanted;
  const ready = devices.filter(({ state }) => state === "device");
  if (ready.length === 1) return undefined;
  if (ready.length > 1) {
    const list = ready.map(({ model, serial }) => `  ${model} (${serial})`).join("\n");
    throw new DevError(`more than one Android device is connected. Name one, as in \`npm run dev:android "Pixel 9"\`, or disconnect the others:\n${list}`);
  }
  const other = devices[0];
  if (other) {
    throw new DevError(
      other.state === "unauthorized"
        ? `${other.model} has not allowed this computer. Unlock it and accept "Allow USB debugging".`
        : `${other.model} is ${other.state}. Reconnect it, or restart the emulator.`,
    );
  }
  if (avds[0]) return avds[0];
  throw new DevError("no Android device is connected and there is no emulator. Connect a phone with USB debugging on, or make an emulator in Android Studio (Device Manager).");
}

// Tools

export function checkCommon(system: System) {
  if (!system.exists(join(system.root, "node_modules/@tauri-apps/cli/package.json"))) {
    throw new DevError("the packages are not installed. Run `npm install`.");
  }
  if (!system.which("cargo")) throw new DevError("cargo is missing. Install Rust with rustup: https://rustup.rs");
  const odin = system.env.ODIN ?? join(system.root, ".tools/odin", system.platform === "win32" ? "odin.exe" : "odin");
  if (!system.exists(odin)) throw new DevError("the Odin compiler is missing. Run `scripts/setup.sh`.");
}

export function checkTarget(system: System, target: string) {
  const libraries = system.run("rustc", ["--print", "target-libdir", "--target", target])?.trim();
  if (!libraries || !system.exists(libraries)) {
    throw new DevError(`Rust has no ${target} target. Run \`rustup target add ${target}\`.`);
  }
}

function planIos(system: System, device: string | undefined, extra: string[]): Plan {
  if (system.platform !== "darwin") throw new DevError("the iOS simulator needs a Mac with Xcode.");
  checkCommon(system);
  if (system.run("xcodebuild", ["-version"]) === null) {
    throw new DevError("Xcode is missing or not selected. Install it, open it once, then run `sudo xcode-select -s /Applications/Xcode.app`.");
  }
  checkTarget(system, "aarch64-apple-ios-sim");
  const list = system.run("xcrun", ["simctl", "list", "devices", "available", "--json"]);
  if (list === null) throw new DevError("`xcrun simctl list` failed. Open Xcode once so that it installs its components.");
  const simulator = chooseSimulator(parseSimulators(list), device, system.env.PC_IOS_SIMULATOR);
  return {
    command: ["ios", "dev", simulator.name, ...extra],
    // Tauri takes a name only, which several simulators or a connected iPhone can match: see simulator-only/xcrun.
    env: {
      PC_SIMULATOR: simulator.udid,
      PATH: `${join(system.root, "scripts/simulator-only")}:${system.env.PATH ?? ""}`,
    },
    note: `${describeSimulator(simulator)}, ${simulator.udid}`,
  };
}

export function androidTools(system: System): { adb: string; emulator: string; env: Record<string, string> } {
  const usual = { darwin: "Library/Android/sdk", win32: "AppData/Local/Android/Sdk" }[system.platform] ?? "Android/Sdk";
  const sdk = system.env.ANDROID_HOME ?? join(system.home, usual);
  if (!system.exists(sdk)) {
    throw new DevError(`the Android SDK is not at ${sdk}. Install Android Studio, or set ANDROID_HOME.`);
  }
  const exe = system.platform === "win32" ? ".exe" : "";
  const adb = join(sdk, "platform-tools", `adb${exe}`);
  if (!system.exists(adb)) throw new DevError("adb is missing. Install `platform-tools` with Android Studio's SDK Manager.");
  const gradle = system.read(join(system.root, "src-tauri/gen/android/app/build.gradle.kts"));
  const version = /ndkVersion = "(.+)"/.exec(gradle)?.[1];
  if (!version) throw new DevError("src-tauri/gen/android/app/build.gradle.kts names no ndkVersion.");
  const ndk = system.env.NDK_HOME ?? join(sdk, "ndk", version);
  if (!system.exists(ndk)) {
    throw new DevError(`the NDK is not at ${ndk}. Install "NDK (Side by side)" ${version} with Android Studio's SDK Manager, or set NDK_HOME.`);
  }
  // Android Studio's Java, where Tauri looks for it as well.
  const studio = "/Applications/Android Studio.app/Contents/jbr/Contents/Home";
  const java = system.env.JAVA_HOME ?? (system.exists(studio) ? studio : undefined);
  if (!java || !system.exists(java)) {
    throw new DevError("Java is missing. Set JAVA_HOME to a JDK 17 or later.");
  }
  return {
    adb,
    emulator: join(sdk, "emulator", `emulator${exe}`),
    env: { ANDROID_HOME: sdk, NDK_HOME: ndk, JAVA_HOME: java },
  };
}

const androidTargets: Record<string, string> = {
  "arm64-v8a": "aarch64-linux-android",
  "armeabi-v7a": "armv7-linux-androideabi",
  x86: "i686-linux-android",
  x86_64: "x86_64-linux-android",
};

function planAndroid(system: System, device: string | undefined, extra: string[]): Plan {
  checkCommon(system);
  const { adb, emulator, env } = androidTools(system);
  const list = system.run(adb, ["devices", "-l"]);
  if (list === null) throw new DevError("`adb devices` failed. Try `adb kill-server`.");
  const devices = parseAdbDevices(list);
  const avds = system.exists(emulator) ? parseAvds(system.run(emulator, ["-list-avds"]) ?? "") : [];
  const name = chooseAndroid(devices, avds, device);
  const ready = devices.find(({ state }) => state === "device");
  // An emulator that is not running yet has the processor of this computer. A phone that is named is arm64.
  const abi = name ? undefined : system.run(adb, ["-s", ready?.serial ?? "", "shell", "getprop", "ro.product.cpu.abi"])?.trim();
  const emulated = name && avds.includes(name) && system.arch === "x64" ? "x86_64" : "arm64-v8a";
  checkTarget(system, androidTargets[abi ?? emulated] ?? "aarch64-linux-android");
  return {
    command: ["android", "dev", ...(name ? [name] : []), ...extra],
    env,
    note: name ?? ready?.model ?? "the connected device",
  };
}

// A relay on this computer

/** The variable a debug build reads (core/crates/marmot/src/runtime/development.rs). simctl passes on those with SIMCTL_CHILD_. */
export const relayVariable = "PEOPLES_CHAT_RELAY";
export const simulatorRelayVariable = `SIMCTL_CHILD_${relayVariable}`;

/** A `ws://` address on localhost or a loopback address, as the app takes it; anything else is an error. */
export function localRelay(text: string, origin = "--relay"): string {
  const address = text.trim();
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new DevError(`${origin}: "${text}" is not an address like ws://127.0.0.1:7777.`);
  }
  if (url.protocol !== "ws:") throw new DevError(`${origin}: "${text}" is not a ws:// address.`);
  const local = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (!local || url.username || url.password) {
    throw new DevError(`${origin}: "${text}" is not on this computer. Use localhost or a loopback address, as in ws://127.0.0.1:7777.`);
  }
  return address;
}

/** Takes `--relay <address>` or `--relay=<address>` out of the arguments, wherever it is: Tauri has no such option. */
export function takeRelay(args: string[]): { relay?: string; rest: string[] } {
  const rest: string[] = [];
  let relay: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg !== "--relay" && !arg.startsWith("--relay=")) {
      rest.push(arg);
      continue;
    }
    const value = arg === "--relay" ? args[(index += 1)] : arg.slice("--relay=".length);
    if (value === undefined || value === "" || value.startsWith("-")) throw new DevError("--relay needs an address, as in --relay ws://127.0.0.1:7777.");
    if (relay !== undefined) throw new DevError("--relay: one relay at a time.");
    relay = localRelay(value);
  }
  return { relay, rest };
}

/** The variables that bring the relay to the app, on each platform. */
function relayEnv(platform: string, extra: string[], relay: string | undefined): Record<string, string> {
  if (relay === undefined) return {};
  if (extra.includes("--release") || extra.includes("-r")) {
    throw new DevError("--relay: a release build ignores it, and would use the public relays. Leave out --release.");
  }
  if (platform === "android") {
    throw new DevError("--relay: Android starts apps without a variable from outside, so the app cannot read it there. Use the desktop or the iOS simulator.");
  }
  // simctl, which Tauri calls to start the app, passes these on without the prefix.
  return { [platform === "ios" ? simulatorRelayVariable : relayVariable]: relay };
}

/** `extra` is Tauri's options, and after a `--` cargo's: the address goes before those. */
function withDevUrl(command: string[], extra: string[], port: number): string[] {
  return [...command.slice(0, command.length - extra.length), ...devUrlConfig(port), ...extra];
}

export async function plan(platform: string, device: string | undefined, extra: string[], system: System, relay?: string, portOption?: string): Promise<Plan> {
  const port = choosePort(portOption, system.env);
  let result: Plan;
  if (platform === "web") {
    if (device) throw new DevError(`the browser takes no device, "${device}" is one too many.`);
    if (relay !== undefined) throw new DevError("--relay: the browser has the fake back end, which uses no relay. Use dev:desktop or dev:ios.");
    if (!system.exists(join(system.root, "node_modules/vite/package.json"))) throw new DevError("the packages are not installed. Run `npm install`.");
    // Vite's own options, such as --host, pass through.
    result = { command: ["--port", String(port), "--strictPort", ...extra], env: {}, note: `http://localhost:${port}` };
  } else if (platform === "desktop") {
    if (device) throw new DevError(`the desktop takes no device, "${device}" is one too many.`);
    checkCommon(system);
    result = { command: ["dev", ...extra], env: relayEnv(platform, extra, relay), note: "this computer" };
  } else if (platform === "ios") {
    const env = relayEnv(platform, extra, relay);
    result = planIos(system, device, extra);
    result.env = { ...result.env, ...env };
  } else if (platform === "android") {
    relayEnv(platform, extra, relay);
    result = planAndroid(system, device, extra);
  } else {
    throw new DevError("usage: node scripts/dev.ts web|desktop|ios|android [device] [--port <n>] [--relay ws://127.0.0.1:<port>] [-- arguments for tauri]");
  }
  if (platform !== "web") {
    // Tauri starts `npm run dev`, which is this script again: it reads the port from the variable.
    result.command = withDevUrl(result.command, extra, port);
    result.env = { ...result.env, [portVariable]: String(port) };
    result.note += `, front end on port ${port}`;
  }
  if (relay !== undefined) result.note += `, with the relay ${relay} only`;
  await checkPort(system, port);
  return result;
}

/** `[device] [-- …]`. npm leaves out the `--`, so Tauri's options start at the first dash. */
export function parseArguments(args: string[]): { device?: string; extra: string[] } {
  const dash = args.findIndex((arg) => arg.startsWith("-"));
  const own = dash < 0 ? args : args.slice(0, dash);
  const extra = dash < 0 ? [] : args.slice(args[dash] === "--" ? dash + 1 : dash);
  if (own.length > 1) throw new DevError(`one device at a time, and a name with spaces needs quotes: "${own.join(" ")}".`);
  return { device: own[0] || undefined, extra };
}

export function thisComputer(): System {
  const root = join(import.meta.dirname, "..");
  return {
    platform: process.platform,
    arch: process.arch,
    home: homedir(),
    root,
    env: process.env,
    exists: existsSync,
    read: (path) => readFileSync(path, "utf8"),
    which: (program) => spawnSync(program, ["--version"], { cwd: root, stdio: "ignore" }).status === 0,
    run(program, args) {
      const { status, stdout } = spawnSync(program, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      return status === 0 ? stdout : null;
    },
    portFree: async (number) => {
      // Vite listens on `localhost`, which is either of these.
      for (const host of ["127.0.0.1", "::1"]) {
        const free = await new Promise<boolean>((resolve) => {
          const server = createServer();
          server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "EADDRINUSE"));
          server.listen(number, host, () => server.close(() => resolve(true)));
        });
        if (!free) return false;
      }
      return true;
    },
  };
}

// Running, and leaving nothing behind. Tauri does not always stop the Vite server it started (`--no-watch`, a signal), so
// Tauri has a process group of its own, which is stopped when Tauri or this script ends, however that happens.

const posix = process.platform !== "win32";
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The processes of a group, from `ps -axo pid=,pgid=,comm=`, without the Android emulator, which stays open. */
export function groupMembers(ps: string, group: number): number[] {
  return ps.split("\n").flatMap((line) => {
    const [, pid, of, program = ""] = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line) ?? [];
    if (Number(of) !== group || /^(emulator|qemu-system|crashpad_handler|netsimd)/.test(basename(program))) return [];
    return [Number(pid)];
  });
}

/** Sends the signal to the group (0 only looks), and says whether anything was there to get it. */
function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
  // Windows has no groups. What a process that has ended left there is not found.
  if (!posix) return signal !== 0 && spawnSync("taskkill", ["/pid", String(group), "/T", "/F"], { stdio: "ignore" }).status === 0;
  const { status, stdout } = spawnSync("ps", ["-axo", "pid=,pgid=,comm="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let sent = false;
  for (const pid of status === 0 ? groupMembers(stdout, group) : [-group]) {
    try {
      process.kill(pid, signal);
      sent = true;
    } catch {
      // It ended meanwhile.
    }
  }
  return sent;
}

/** Three seconds to end, then no choice. */
async function stopGroup(group: number) {
  if (!signalGroup(group, "SIGTERM")) return;
  for (let look = 0; look < 15; look += 1) {
    await wait(200);
    if (!signalGroup(group, 0)) return;
  }
  signalGroup(group, "SIGKILL");
}

/** `dev.ts --guard`, a process apart. Its input ends when dev.ts does, also when that was killed; then it stops the group. */
async function guard() {
  for (const signal of signals) process.on(signal, () => {});
  let group = "";
  for await (const chunk of process.stdin) group += chunk;
  if (Number(group) > 1) await stopGroup(Number(group));
}

/** Whoever started this: the parent, and the one behind npm, because npm does not notice when its own parent goes away. */
function starters(): number[] {
  const found = [process.ppid];
  if (posix && process.env.npm_lifecycle_event) {
    found.push(Number(spawnSync("ps", ["-o", "ppid=", "-p", String(process.ppid)], { encoding: "utf8" }).stdout));
  }
  return found.filter((pid) => pid > 1);
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Runs Tauri until it, or whoever started this, ends; then stops all that Tauri started. Returns the exit code. */
export async function launch(root: string, { command, env }: Pick<Plan, "command" | "env">): Promise<number> {
  const parent = process.ppid;
  const started = starters();
  const guarding = spawn(process.execPath, [import.meta.filename, "--guard"], { detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  const child = spawn(process.execPath, [join(root, "scripts/with-tools.ts"), process.execPath, join(root, "node_modules/@tauri-apps/cli/tauri.js"), ...command], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
    detached: posix,
  });
  const ended = new Promise<number>((resolve, reject) => child.on("error", reject).on("exit", (code) => resolve(code ?? 1)));
  // Without a guard, only the case that this script is killed is not covered.
  guarding.on("error", () => {});
  guarding.stdin.on("error", () => {});
  const group = child.pid;
  if (group === undefined) return ended;
  guarding.stdin.write(String(group));

  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    // Asked once, it can end in its own way. After five seconds, or when asked again, it is stopped.
    if (stopping) return void stopGroup(group);
    stopping = true;
    signalGroup(group, signal);
    setTimeout(() => void stopGroup(group), 5000).unref();
  };
  for (const signal of signals) process.on(signal, () => stop(signal));
  const look = setInterval(() => {
    if (process.ppid === parent && started.every(exists)) return;
    clearInterval(look);
    stop("SIGTERM");
  }, 500);
  const code = await ended;
  clearInterval(look);
  await stopGroup(group);
  return code;
}

/** Vite in the browser, or under Tauri, which stops it with its group. Ctrl-C reaches both; a signal to this one alone is passed on. */
async function serve(root: string, args: string[]): Promise<number> {
  const child = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), ...args], { cwd: root, stdio: "inherit" });
  for (const signal of signals) process.on(signal, () => child.kill(signal));
  return new Promise<number>((resolve, reject) => child.on("error", reject).on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0))));
}

async function main() {
  const [platform = "", ...args] = process.argv.slice(2);
  if (platform === "--guard") return guard();
  const system = thisComputer();
  const { relay, rest: withoutRelay } = takeRelay(args);
  const { port, rest } = takePort(withoutRelay);
  const { device, extra } = parseArguments(rest);
  const result = await plan(platform, device, extra, system, relay, port);
  console.log(`dev: ${platform} on ${result.note}`);
  process.exit(platform === "web" ? await serve(system.root, result.command) : await launch(system.root, result));
}

if (process.argv[1]?.endsWith("scripts/dev.ts")) {
  main().catch((error) => {
    if (!(error instanceof DevError)) throw error;
    console.error(`dev: ${error.message}`);
    process.exit(1);
  });
}
