// SPDX-License-Identifier: AGPL-3.0-only
// Runs the app with live reload: `node scripts/dev.ts desktop|ios|android [device] [-- arguments for tauri]`.
// It checks the tools, chooses a device and starts `tauri … dev` through with-tools.ts. See docs/development.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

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

const port = 1420;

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

/** The one named; else an iPhone that is running; else an iPhone with the newest iOS. */
export function chooseSimulator(simulators: Simulator[], wanted?: string): Simulator {
  if (wanted) {
    const same = (text: string) => text.toLowerCase() === wanted.toLowerCase();
    const matches = simulators.filter(({ name, udid }) => same(name) || same(udid));
    const found = matches.find(({ booted }) => booted) ?? matches[0];
    if (found) return found;
    const known = [...new Set(simulators.map(({ name }) => name))].map((name) => `  ${name}`).join("\n");
    throw new DevError(`no iOS ${minimumIos} or later simulator is called "${wanted}". ${known ? `There are:\n${known}` : "There is none at all."}`);
  }
  const phones = simulators.filter(({ name }) => name.startsWith("iPhone"));
  const found = phones.find(({ booted }) => booted) ?? phones[0];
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

function checkCommon(system: System) {
  if (!system.exists(join(system.root, "node_modules/@tauri-apps/cli/package.json"))) {
    throw new DevError("the packages are not installed. Run `npm install`.");
  }
  if (!system.which("cargo")) throw new DevError("cargo is missing. Install Rust with rustup: https://rustup.rs");
  const odin = system.env.ODIN ?? join(system.root, ".tools/odin", system.platform === "win32" ? "odin.exe" : "odin");
  if (!system.exists(odin)) throw new DevError("the Odin compiler is missing. Run `scripts/setup.sh`.");
}

function checkTarget(system: System, target: string) {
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
  const simulator = chooseSimulator(parseSimulators(list), device);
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

function androidTools(system: System): { adb: string; emulator: string; env: Record<string, string> } {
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

export async function plan(platform: string, device: string | undefined, extra: string[], system: System): Promise<Plan> {
  let result: Plan;
  if (platform === "desktop") {
    if (device) throw new DevError(`the desktop takes no device, "${device}" is one too many.`);
    checkCommon(system);
    result = { command: ["dev", ...extra], env: {}, note: "this computer" };
  } else if (platform === "ios") {
    result = planIos(system, device, extra);
  } else if (platform === "android") {
    result = planAndroid(system, device, extra);
  } else {
    throw new DevError("usage: node scripts/dev.ts desktop|ios|android [device] [-- arguments for tauri]");
  }
  // Tauri would show whatever answers there, such as the front end of another checkout.
  if (!(await system.portFree(port))) {
    throw new DevError(`port ${port} is in use, probably by another \`npm run dev\`. Stop that one first.`);
  }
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

function thisComputer(): System {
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

async function main() {
  const [platform = "", ...args] = process.argv.slice(2);
  const system = thisComputer();
  const { device, extra } = parseArguments(args);
  const { command, env, note } = await plan(platform, device, extra, system);
  console.log(`dev: ${platform} on ${note}`);
  const child = spawn(process.execPath, [join(system.root, "scripts/with-tools.ts"), process.execPath, join(system.root, "node_modules/@tauri-apps/cli/tauri.js"), ...command], {
    cwd: system.root,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  process.exit(await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1))));
}

if (process.argv[1]?.endsWith("scripts/dev.ts")) {
  main().catch((error) => {
    if (!(error instanceof DevError)) throw error;
    console.error(`dev: ${error.message}`);
    process.exit(1);
  });
}
