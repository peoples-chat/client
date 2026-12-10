// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/dev.ts: which device it chooses, what it says, and that nothing else starts a simulator. No test starts one.
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chooseAndroid,
  choosePort,
  chooseSimulator,
  defaultPort,
  devUrlConfig,
  groupMembers,
  localRelay,
  parseAdbDevices,
  parseArguments,
  parseAvds,
  parseSimulators,
  plan,
  portHolder,
  type System,
  takePort,
  takeRelay,
} from "../scripts/dev";
import { launchArguments, simctlEnvironment } from "../scripts/plain-launches";
import { only } from "../scripts/simulator-only/only";

const read = (path: string) => readFileSync(path, "utf8");
const scripts: Record<string, string> = JSON.parse(read("package.json")).scripts;

const runtime = (version: string, ...devices: [name: string, udid: string, state?: string][]) => ({
  [`com.apple.CoreSimulator.SimRuntime.${version}`]: devices.map(([name, udid, state = "Shutdown"]) => ({ name, udid, state, isAvailable: true })),
});
const list = (...runtimes: ReturnType<typeof runtime>[]) => JSON.stringify({ devices: Object.assign({}, ...runtimes) });
const usual = list(
  runtime("iOS-17-2", ["iPhone 15", "A", "Booted"]),
  runtime("iOS-18-5", ["iPhone 16", "B"]),
  runtime("iOS-26-4", ["iPhone 17 Pro", "C"], ["iPhone 17", "D"]),
  runtime("iOS-27-2", ["iPad mini", "E"], ["iPhone 18 Pro", "F"], ["iPhone 17", "G"]),
  runtime("watchOS-27-2", ["Apple Watch", "H", "Booted"]),
);

const computer = (changes: Partial<System> & { missing?: string[]; output?: Record<string, string | null> } = {}): System => {
  const { missing = [], output = {}, ...rest } = changes;
  const answers: Record<string, string | null> = {
    xcodebuild: "Xcode 27.2",
    rustc: "/rust/lib\n",
    xcrun: usual,
    "/sdk/platform-tools/adb": "List of devices attached\n\n",
    "/sdk/emulator/emulator": "Pixel_9\n",
    ...output,
  };
  return {
    platform: "darwin",
    arch: "arm64",
    home: "/home",
    root: "/app",
    env: { ANDROID_HOME: "/sdk", JAVA_HOME: "/jdk" },
    exists: (path) => !missing.some((part) => path.includes(part)),
    read: () => 'ndkVersion = "29.0.1"',
    which: (program) => !missing.includes(program),
    run: (program) => answers[program] ?? null,
    portFree: async () => true,
    ...rest,
  };
};
const start = (platform: string, device?: string, system = computer(), extra: string[] = [], relay?: string, port?: string) => plan(platform, device, extra, system, relay, port);
/** What every Tauri command has: the front end's address on the default port, and the port for `npm run dev`. */
const url = devUrlConfig(1420);
const port = { PC_DEV_PORT: "1420" };

describe("the simulator", () => {
  const simulators = parseSimulators(usual);

  it("is one the app runs on: iOS 18 or later, not a watch", () => {
    expect(simulators.map(({ udid }) => udid)).toEqual(["E", "F", "G", "C", "D", "B"]);
    expect(JSON.parse(read("src-tauri/tauri.conf.json")).bundle.iOS.minimumSystemVersion).toBe("18.0");
  });

  it("is an iPhone with the newest iOS when none is named", () => {
    expect(chooseSimulator(simulators).udid).toBe("F");
  });

  it("is an iPhone that is running, when none is named and one is", () => {
    const running = parseSimulators(list(runtime("iOS-26-4", ["iPhone 17", "D", "Booted"]), runtime("iOS-27-2", ["iPhone 18 Pro", "F"], ["iPad mini", "E", "Booted"])));
    expect(chooseSimulator(running).udid).toBe("D");
  });

  it("is the one named, by name or identifier, in any case", () => {
    expect(chooseSimulator(simulators, "iphone 16").udid).toBe("B");
    expect(chooseSimulator(simulators, "ipad mini").udid).toBe("E");
    expect(chooseSimulator(simulators, "c").udid).toBe("C");
  });

  it("is not another one when the name is wrong: the message lists the names", () => {
    expect(() => chooseSimulator(simulators, "iPhone 15")).toThrow('no iOS 18 or later simulator is called "iPhone 15". There are:\n  iPad mini\n  iPhone 18 Pro\n');
    expect(() => chooseSimulator([], "iPhone 15")).toThrow("There is none at all.");
  });

  describe("on a Mac with an iPhone Duo", () => {
    const devices = (...running: string[]) => {
      const phone = (name: string, udid: string): [string, string, string] => [name, udid, running.includes(udid) ? "Booted" : "Shutdown"];
      return parseSimulators(
        list(
          runtime("iOS-27-2", phone("iPhone Duo", "DUO"), phone("iPhone Air", "AIR"), phone("iPhone 17e", "E17"), phone("iPhone 18 Pro Max", "MAX"), phone("iPhone 18 Pro", "PRO"), phone("iPhone 17", "N17")),
          runtime("iOS-26-4", phone("iPhone 17", "OLD"), phone("iPhone 16 Plus", "PLUS")),
        ),
      );
    };

    it("is the one on the command line, before the setting and a running one", () => {
      expect(chooseSimulator(devices("OLD"), "iPhone Duo", "iPhone Air").udid).toBe("DUO");
    });

    it("is then the one of PC_IOS_SIMULATOR, a name or identifier, before a running one", async () => {
      expect(chooseSimulator(devices("OLD"), undefined, "iphone air").udid).toBe("AIR");
      expect(chooseSimulator(devices("OLD"), undefined, "n17").udid).toBe("N17");
      const { command } = await start("ios", undefined, computer({ env: { PC_IOS_SIMULATOR: "C" } }));
      expect(command).toEqual(["ios", "dev", "iPhone 17 Pro", ...url]);
    });

    it("is then a running iPhone, of any kind", () => {
      expect(chooseSimulator(devices("OLD")).udid).toBe("OLD");
      expect(chooseSimulator(devices("DUO"), undefined, "").udid).toBe("DUO");
    });

    it("is then an ordinary one with the newest iOS", () => {
      expect(chooseSimulator(devices()).udid).toBe("PRO");
      expect(chooseSimulator(devices().filter(({ udid }) => udid !== "PRO")).udid).toBe("N17");
      expect(chooseSimulator(devices().filter(({ udid }) => !["PRO", "N17"].includes(udid))).udid).toBe("OLD");
    });

    it("is only then another", () => {
      expect(chooseSimulator(devices().filter(({ udid }) => !["PRO", "N17", "OLD"].includes(udid))).udid).toBe("DUO");
      for (const name of ["iPhone 16 Plus", "iPhone 17e", "iPhone Air", "iPhone Duo", "iPhone SE (3rd generation)"]) {
        expect(chooseSimulator(parseSimulators(list(runtime("iOS-27-2", [name, "X"]), runtime("iOS-18-0", ["iPhone 16", "Y"])))).udid).toBe("Y");
      }
    });

    it("is never guessed when the setting is wrong: the error lists those there are", () => {
      expect(() => chooseSimulator(devices("OLD"), undefined, "iPhone 99")).toThrow(
        'no iOS 18 or later simulator is called "iPhone 99" (PC_IOS_SIMULATOR). There are:\n  iPhone Duo\n  iPhone Air\n  iPhone 17e\n  iPhone 18 Pro Max\n  iPhone 18 Pro\n  iPhone 17\n  iPhone 16 Plus',
      );
    });
  });

  it("has to exist", () => {
    expect(() => chooseSimulator([])).toThrow("no iPhone simulator with iOS 18 or later. Install one");
  });
});

describe("what Tauri sees on iOS", () => {
  it("is the chosen simulator, also when others have the same name", () => {
    const seen = JSON.parse(only(usual, "D"));
    expect(Object.values(seen.devices).flat()).toEqual([{ name: "iPhone 17", udid: "D", state: "Shutdown", isAvailable: true }]);
    expect(Object.keys(seen.devices)).toEqual(Object.keys(JSON.parse(usual).devices));
  });

  it("is no connected iPhone: the list of them and ios-deploy fail, without asking a device", () => {
    const folder = "scripts/simulator-only";
    const listed = spawnSync(`${folder}/xcrun`, ["devicectl", "list", "devices"], { encoding: "utf8" });
    expect([listed.status, listed.stdout, listed.stderr]).toEqual([1, "", "xcrun: dev:ios uses simulators only\n"]);
    const detected = spawnSync(`${folder}/ios-deploy`, ["--detect"], { encoding: "utf8" });
    expect([detected.status, detected.stdout, detected.stderr]).toEqual([1, "", ""]);
  });
});

describe("the Android device", () => {
  const adb = `* daemon started successfully
List of devices attached
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1
38201FDJH00123         unauthorized usb:1-1 transport_id:2
R5CT                   offline
`;

  it("is read from adb", () => {
    expect(parseAdbDevices(adb)).toEqual([
      { serial: "emulator-5554", state: "device", model: "sdk gphone64 arm64" },
      { serial: "38201FDJH00123", state: "unauthorized", model: "38201FDJH00123" },
      { serial: "R5CT", state: "offline", model: "R5CT" },
    ]);
    expect(parseAvds("INFO    | Storing crashdata in: /tmp\nPixel_9\nMedium_Phone_API_36.1\n")).toEqual(["Pixel_9", "Medium_Phone_API_36.1"]);
  });

  it("is the only one connected, which Tauri takes without a name", () => {
    expect(chooseAndroid(parseAdbDevices(adb), ["Pixel_9"])).toBeUndefined();
  });

  it("is the first emulator when nothing is connected", () => {
    expect(chooseAndroid([], ["Pixel_9", "Pixel_8"])).toBe("Pixel_9");
  });

  it("is the one named", () => {
    expect(chooseAndroid(parseAdbDevices(adb), [], "Pixel 8")).toBe("Pixel 8");
  });

  it("is never guessed among several", () => {
    const two = parseAdbDevices("a1 device model:Pixel_9\nb2 device model:Pixel_8\n");
    expect(() => chooseAndroid(two, [])).toThrow("more than one Android device is connected");
    expect(() => chooseAndroid(two, [])).toThrow("  Pixel 9 (a1)\n  Pixel 8 (b2)");
  });

  it("has to be ready: the message says what to do", () => {
    expect(() => chooseAndroid(parseAdbDevices("a1 unauthorized"), ["Pixel_9"])).toThrow("a1 has not allowed this computer");
    expect(() => chooseAndroid(parseAdbDevices("a1 offline"), [])).toThrow("a1 is offline");
    expect(() => chooseAndroid([], [])).toThrow("no Android device is connected and there is no emulator");
  });
});

describe("the command", () => {
  it("is tauri dev on the desktop", async () => {
    expect((await start("desktop")).command).toEqual(["dev", ...url]);
    await expect(start("desktop", "iPhone 17")).rejects.toThrow("the desktop takes no device");
  });

  it("is tauri ios dev with the chosen simulator", async () => {
    const { command, env, note } = await start("ios", undefined, computer({ env: { PATH: "/bin" } }), ["--no-watch"]);
    expect(command).toEqual(["ios", "dev", "iPhone 18 Pro", ...url, "--no-watch"]);
    expect(note).toBe("iPhone 18 Pro (iOS 27.2), F, front end on port 1420");
    expect(env).toEqual({ PC_SIMULATOR: "F", PATH: "/app/scripts/simulator-only:/bin", ...port });
  });

  it("is tauri android dev, with the SDK, NDK and Java it found", async () => {
    const { command, env } = await start("android", undefined, computer({ env: { JAVA_HOME: "/jdk" }, home: "/home", output: { "/home/Library/Android/sdk/platform-tools/adb": "", "/home/Library/Android/sdk/emulator/emulator": "Pixel_9\n" } }));
    expect(command).toEqual(["android", "dev", "Pixel_9", ...url]);
    expect(env).toEqual({ ANDROID_HOME: "/home/Library/Android/sdk", NDK_HOME: "/home/Library/Android/sdk/ndk/29.0.1", JAVA_HOME: "/jdk", ...port });
  });

  it("goes through with-tools.ts, and each platform has one in package.json", () => {
    expect(read("scripts/dev.ts")).toContain('"scripts/with-tools.ts"');
    for (const platform of ["desktop", "ios", "android"]) expect(scripts[`dev:${platform}`]).toBe(`node scripts/dev.ts ${platform}`);
  });

  it("takes one device, and Tauri's options after --, with or without npm, which leaves the -- out", () => {
    expect(parseArguments([])).toEqual({ device: undefined, extra: [] });
    expect(parseArguments(["iPhone 17", "--", "--no-watch"])).toEqual({ device: "iPhone 17", extra: ["--no-watch"] });
    expect(() => parseArguments(["iPhone", "17"])).toThrow('a name with spaces needs quotes: "iPhone 17"');
    expect(parseArguments(["iPhone 17", "--no-watch"])).toEqual({ device: "iPhone 17", extra: ["--no-watch"] });
    expect(parseArguments(["--release"])).toEqual({ device: undefined, extra: ["--release"] });
    expect(parseArguments(["--", "--release", "--", "--locked"])).toEqual({ device: undefined, extra: ["--release", "--", "--locked"] });
  });
});

describe("what is missing", () => {
  const cases: [string, string, System, string][] = [
    ["the packages", "desktop", computer({ missing: ["@tauri-apps/cli"] }), "Run `npm install`"],
    ["cargo", "desktop", computer({ missing: ["cargo"] }), "cargo is missing"],
    ["Odin", "desktop", computer({ missing: ["odin"] }), "Run `scripts/setup.sh`"],
    ["a Mac", "ios", computer({ platform: "linux" }), "needs a Mac"],
    ["Xcode", "ios", computer({ output: { xcodebuild: null } }), "Xcode is missing"],
    ["the Rust target for iOS", "ios", computer({ missing: ["/rust/lib"] }), "rustup target add aarch64-apple-ios-sim"],
    ["the simulators' list", "ios", computer({ output: { xcrun: null } }), "simctl list` failed"],
    ["the Android SDK", "android", computer({ missing: ["/sdk"] }), "the Android SDK is not at /sdk"],
    ["adb", "android", computer({ missing: ["adb"] }), "adb is missing"],
    ["the NDK", "android", computer({ missing: ["/ndk"] }), '"NDK (Side by side)" 29.0.1'],
    ["Java", "android", computer({ missing: ["/jdk"] }), "Java is missing"],
    ["an answer from adb", "android", computer({ output: { "/sdk/platform-tools/adb": null } }), "adb devices` failed"],
    ["the Rust target for Android", "android", computer({ missing: ["/rust/lib"] }), "rustup target add aarch64-linux-android"],
    ["the Rust target of an Intel computer's emulator", "android", computer({ arch: "x64", missing: ["/rust/lib"] }), "rustup target add x86_64-linux-android"],
    ["the platform", "phone", computer(), "usage: "],
    ["the port", "desktop", computer({ portFree: async () => false }), "port 1420 is in use"],
  ];
  it.each(cases)("is said: %s", async (_, platform, system, message) => {
    await expect(start(platform, undefined, system)).rejects.toThrow(message);
  });

  it("is one line on the terminal, and exit code 1", () => {
    const { status, stderr, stdout } = spawnSync(process.execPath, ["scripts/dev.ts", "phone"], { encoding: "utf8" });
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toMatch(/^dev: usage: .*\n$/);
  });
});

// A checkout with a pretend Tauri, which starts a server three processes down, as Tauri does: sh, npm, Vite.
describe.skipIf(process.platform === "win32")("what Tauri started", () => {
  let root: string;
  let processes: ChildProcess[];
  beforeEach(() => {
    processes = [];
    root = mkdtempSync(join(tmpdir(), "peoples-chat-dev-"));
    cpSync("scripts/dev.ts", join(root, "scripts/dev.ts"));
    cpSync("scripts/with-tools.ts", join(root, "scripts/with-tools.ts"));
    // with-tools.ts prepares the call engine (#1048); PC_WEBRTC_SKIP (below) keeps it from doing that here.
    cpSync("scripts/webrtc-engine.ts", join(root, "scripts/webrtc-engine.ts"));
    // And checks the iOS project against the features (#1092); there is none here, so it lets Tauri start.
    cpSync("scripts/ios-push.ts", join(root, "scripts/ios-push.ts"));
    mkdirSync(join(root, "node_modules/@tauri-apps/cli"), { recursive: true });
    const file = (name: string, text: string) => writeFileSync(join(root, name), text);
    file("package.json", '{ "type": "module" }');
    file("server.js", `
      import { createServer } from "node:net";
      import { renameSync, writeFileSync } from "node:fs";
      if (process.env.DEAF) for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
      const server = createServer().listen(0, "127.0.0.1", () => {
        writeFileSync("server.tmp", JSON.stringify({ pid: process.pid, port: server.address().port }));
        renameSync("server.tmp", "server.json");
      });`);
    file("npm.js", `
      import { spawn } from "node:child_process";
      spawn(process.execPath, ["server.js"], { stdio: "ignore" });
      setInterval(() => {}, 1000);`);
    file("node_modules/@tauri-apps/cli/package.json", '{ "type": "module" }');
    file("node_modules/@tauri-apps/cli/tauri.js", `
      import { spawn } from "node:child_process";
      import { existsSync } from "node:fs";
      spawn("sh", ["-c", '"$0" npm.js; true', process.execPath], { stdio: "ignore" });
      if (process.env.DEAF) for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
      setInterval(() => { if (process.argv.includes("--no-watch") && existsSync("server.json")) process.exit(3); }, 50);`);
    // Not main(): it wants Xcode and port 1420, which another agent may be using.
    file("run.js", `
      import { launch } from "./scripts/dev.ts";
      process.exit(await launch(import.meta.dirname, { command: process.argv.slice(2), env: {} }));`);
    // The pretend npm: starts run.js as a child and does nothing else, so that it can go away.
    file("parent.js", `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const child = spawn(process.execPath, [process.argv[2] ?? "run.js"], { stdio: "ignore" });
      writeFileSync("child-" + (process.argv[2] ?? "run.js") + ".pid", String(child.pid));
      setInterval(() => {}, 1000);`);
  });
  afterEach(() => {
    for (const child of processes) child.kill("SIGKILL");
    // Only if a test failed is this one still there.
    try {
      process.kill(JSON.parse(read(join(root, "server.json"))).pid, "SIGKILL");
    } catch {
      // It ended, as it should.
    }
    rmSync(root, { recursive: true, force: true });
  });

  const begin = (args: string[], env: Record<string, string> = {}) => {
    const { npm_lifecycle_event: _, ...rest } = process.env;
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: "ignore",
      env: { ...rest, PC_WEBRTC_SKIP: "1", ...env } as NodeJS.ProcessEnv,
    });
    processes.push(child);
    const ended = new Promise<[number | null, string | null]>((resolve) => child.on("exit", (code, signal) => resolve([code, signal])));
    return { child, ended };
  };
  const server = async () => {
    await expect.poll(() => existsSync(join(root, "server.json")), { timeout: 30_000 }).toBe(true);
    return JSON.parse(read(join(root, "server.json"))) as { pid: number; port: number };
  };
  const answers = (port: number) =>
    new Promise<boolean>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => resolve(true)).on("error", () => resolve(false));
      socket.on("connect", () => socket.destroy());
    });
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const gone = async ({ pid, port }: { pid: number; port: number }) => {
    await expect.poll(async () => [alive(pid), await answers(port)], { timeout: 30_000 }).toEqual([false, false]);
  };

  it("is gone when Tauri ends by itself (--no-watch), whose exit code is kept", async () => {
    const { ended } = begin(["run.js", "--no-watch"]);
    const started = await server();
    expect(await ended).toEqual([3, null]);
    expect([alive(started.pid), await answers(started.port)]).toEqual([false, false]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("is gone after %s", async (signal) => {
    const { child, ended } = begin(["run.js"]);
    const started = await server();
    expect(await answers(started.port)).toBe(true);
    child.kill(signal);
    await ended;
    expect([alive(started.pid), await answers(started.port)]).toEqual([false, false]);
  });

  it("is gone although Tauri and the server ignore signals", async () => {
    const { child, ended } = begin(["run.js"], { DEAF: "1" });
    const started = await server();
    child.kill("SIGINT");
    await ended;
    await gone(started);
  });

  it("is gone when dev.ts is killed", async () => {
    const { child } = begin(["run.js"]);
    const started = await server();
    child.kill("SIGKILL");
    await gone(started);
  });

  it("is gone when the parent of dev.ts goes away", async () => {
    const { child } = begin(["parent.js"]);
    const started = await server();
    child.kill("SIGKILL");
    await gone(started);
    const pid = Number(read(join(root, "child-run.js.pid")));
    await expect.poll(() => alive(pid), { timeout: 30_000 }).toBe(false);
  });

  it("is gone when the parent of npm goes away, which npm survives", async () => {
    // parent.js (the terminal) > parent.js (npm) > run.js
    const { child } = begin(["parent.js", "parent.js"], { npm_lifecycle_event: "dev:ios" });
    const started = await server();
    const npm = Number(read(join(root, "child-parent.js.pid")));
    child.kill("SIGKILL");
    await gone(started);
    expect(alive(npm)).toBe(true);
    process.kill(npm, "SIGKILL");
  });

  it("has the variables of the plan, such as the relay for simctl, which with-tools.ts passes on", async () => {
    const file = (name: string, text: string) => writeFileSync(join(root, name), text);
    file("node_modules/@tauri-apps/cli/tauri.js", `
      import { writeFileSync } from "node:fs";
      writeFileSync("env.json", JSON.stringify(process.env));`);
    const { env } = await start("ios", undefined, computer({ env: { PATH: "/bin" } }), [], "ws://127.0.0.1:7777");
    file("relay.js", `
      import { launch } from "./scripts/dev.ts";
      process.exit(await launch(import.meta.dirname, { command: ["ios", "dev"], env: { SIMCTL_CHILD_PEOPLES_CHAT_RELAY: ${JSON.stringify(env.SIMCTL_CHILD_PEOPLES_CHAT_RELAY)} } }));`);
    const { ended } = begin(["relay.js"]);
    expect(await ended).toEqual([0, null]);
    expect(JSON.parse(read(join(root, "env.json"))).SIMCTL_CHILD_PEOPLES_CHAT_RELAY).toBe("ws://127.0.0.1:7777");
  });

  it("is told apart from other groups, and the emulator stays", () => {
    const ps = `  10  10 /usr/local/bin/node
  11  10 /bin/sh
  12  10 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64
  13  10 /sdk/emulator/emulator
  14  10 /sdk/emulator/crashpad_handler
  15  10 /Applications/My App/node
  16 100 node
`;
    expect(groupMembers(ps, 10)).toEqual([10, 11, 15]);
    expect(groupMembers(ps, 16)).toEqual([]);
  });
});

it("is the only thing that starts a simulator or an emulator", () => {
  const files = execFileSync("git", ["ls-files", "--", "scripts", "packaging", "src", "tests", "package.json", "playwright.config.ts"], { encoding: "utf8" });
  const starts = /simctl["', ]+(boot|launch)|(ios|android)["', ]+dev\b|emulator["', ]+-avd/;
  const found = files.trim().split("\n").filter((file) => /\.(ts|tsx|sh|json)$/.test(file) && existsSync(file) && starts.test(read(file)));
  expect(found.filter((file) => file !== "scripts/dev.ts" && file !== "src/dev-command.test.ts")).toEqual([]);
  for (const name of Object.keys(scripts).filter((name) => name !== "dev" && !name.startsWith("dev:"))) expect(scripts[name]).not.toMatch(/dev\.ts|dev:/);
  expect(read("scripts/verify.sh")).not.toMatch(/dev:|dev\.ts/);
  expect(read("scripts/dev.ts")).toContain('["ios", "dev"');
});

it("docs/development.md names every command and every tool", () => {
  const docs = read("docs/development.md");
  for (const text of ["npm run dev`", "npm run dev:desktop", "npm run dev:ios", "npm run dev:android", "scripts/setup.sh", "rustup target add aarch64-apple-ios-sim", "rustup target add aarch64-linux-android", "JAVA_HOME", "NDK_HOME", "ANDROID_HOME", "1420", "PC_IOS_SIMULATOR=", "mise.local.toml", '[env]\nPC_IOS_SIMULATOR = "']) {
    expect(docs).toContain(text);
  }
  expect(read(".gitignore").split("\n")).toContain("mise.local.toml");
  expect(read("README.md")).toContain("docs/development.md");
  for (const [, path = ""] of docs.matchAll(/\]\(([^)#]+)\)/g)) if (!path.startsWith("http")) expect(existsSync(join("docs", path))).toBe(true);
});

describe("--relay", () => {
  const relay = "ws://127.0.0.1:7777";

  it("is a ws:// address on localhost or a loopback address, as the app takes it", () => {
    for (const local of [relay, "ws://localhost:7777", "ws://[::1]:7777/", "ws://127.0.0.2:7777", " ws://127.0.0.1 "]) {
      expect(localRelay(local)).toBe(local.trim());
    }
  });

  it("is refused when it is anything else, with a message that says why", () => {
    const cases: [string, string][] = [
      ["", "is not an address like ws://127.0.0.1:7777"],
      ["127.0.0.1:7777", "is not an address like ws://127.0.0.1:7777"],
      ["localhost:7777", "is not a ws:// address"],
      ["http://127.0.0.1:7777", "is not a ws:// address"],
      ["wss://127.0.0.1:7777", "is not a ws:// address"],
      ["wss://relay.example", "is not a ws:// address"],
      ["ws://relay.example", "is not on this computer"],
      ["ws://127.0.0.1.example", "is not on this computer"],
      ["ws://127.0.0.1@relay.example", "is not on this computer"],
      ["ws://user@127.0.0.1:7777", "is not on this computer"],
      ["ws://192.168.1.2:7777", "is not on this computer"],
      ["ws://localhost.example", "is not on this computer"],
      ["ws://[::ffff:7f00:1]:7777", "is not on this computer"],
    ];
    for (const [value, message] of cases) expect(() => localRelay(value), value).toThrow(message);
  });

  it("is taken out of the arguments wherever it is, with or without =, before the device and Tauri's options", () => {
    expect(takeRelay([])).toEqual({ relay: undefined, rest: [] });
    // npm run dev:ios -- --relay ws://127.0.0.1:7777
    expect(takeRelay(["--relay", relay])).toEqual({ relay, rest: [] });
    expect(takeRelay([`--relay=${relay}`, "--no-watch"])).toEqual({ relay, rest: ["--no-watch"] });
    expect(takeRelay(["iPhone 17", "--", "--no-watch", "--relay", relay])).toEqual({ relay, rest: ["iPhone 17", "--", "--no-watch"] });
    expect(parseArguments(takeRelay(["iPhone 17", "--relay", relay, "--no-watch"]).rest)).toEqual({ device: "iPhone 17", extra: ["--no-watch"] });
    expect(() => takeRelay(["--relay"])).toThrow("--relay needs an address");
    expect(() => takeRelay(["--relay", "--no-watch"])).toThrow("--relay needs an address");
    expect(() => takeRelay(["--relay="])).toThrow("--relay needs an address");
    expect(() => takeRelay(["--relay", relay, "--relay", "ws://localhost:1"])).toThrow("one relay at a time");
    expect(() => takeRelay(["--relay", "wss://relay.example"])).toThrow("is not a ws:// address");
  });

  it("reaches simctl on iOS as SIMCTL_CHILD_PEOPLES_CHAT_RELAY, beside the chosen simulator", async () => {
    const { command, env, note } = await start("ios", undefined, computer({ env: { PATH: "/bin" } }), ["--no-watch"], relay);
    expect(command).toEqual(["ios", "dev", "iPhone 18 Pro", ...url, "--no-watch"]);
    expect(env).toEqual({ PC_SIMULATOR: "F", PATH: "/app/scripts/simulator-only:/bin", SIMCTL_CHILD_PEOPLES_CHAT_RELAY: relay, ...port });
    expect(note).toBe(`iPhone 18 Pro (iOS 27.2), F, front end on port 1420, with the relay ${relay} only`);
  });

  it("is PEOPLES_CHAT_RELAY on the desktop, and nothing without it", async () => {
    expect((await start("desktop", undefined, computer(), [], relay)).env).toEqual({ PEOPLES_CHAT_RELAY: relay, ...port });
    expect((await start("desktop")).env).toEqual(port);
    expect((await start("ios", undefined, computer({ env: { PATH: "/bin" } }))).env).not.toHaveProperty("SIMCTL_CHILD_PEOPLES_CHAT_RELAY");
  });

  it("is refused for a release build, which ignores it, and on Android, where the app cannot read it", async () => {
    for (const release of ["--release", "-r"]) {
      await expect(start("ios", undefined, computer(), [release], relay)).rejects.toThrow("a release build ignores it");
      await expect(start("desktop", undefined, computer(), [release], relay)).rejects.toThrow("a release build ignores it");
    }
    await expect(start("android", undefined, computer(), [], relay)).rejects.toThrow("the app cannot read it there");
  });

  it("is in docs/development.md, for both scripts", () => {
    const docs = read("docs/development.md");
    expect(docs).toContain("npm run dev:ios -- --relay ws://127.0.0.1:7777");
    expect(docs).toContain("node scripts/plain-launches.ts <simulator> --relay ws://127.0.0.1:7777");
  });
});

describe("the port", () => {
  it("is 1420 by default, as in tauri.conf.json, which only Tauri's --config overrides", async () => {
    expect(choosePort(undefined, {})).toBe(1420);
    expect(defaultPort).toBe(1420);
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(conf.build.devUrl).toBe(`http://localhost:${defaultPort}`);
    expect(conf.build.beforeDevCommand).toBe("npm run dev");
    expect(scripts.dev).toBe("node scripts/dev.ts web");
    expect((await start("web")).command).toEqual(["--port", "1420", "--strictPort"]);
  });

  it("is the one of --port, with or without =, wherever it is, and not one of cargo's after --", () => {
    expect(takePort([])).toEqual({ port: undefined, rest: [] });
    expect(takePort(["--port", "1430"])).toEqual({ port: "1430", rest: [] });
    expect(takePort(["iPhone 17", "--port=1430", "--no-watch"])).toEqual({ port: "1430", rest: ["iPhone 17", "--no-watch"] });
    expect(takePort(["--no-watch", "--", "--port", "9"])).toEqual({ port: undefined, rest: ["--no-watch", "--", "--port", "9"] });
    expect(parseArguments(takePort(takeRelay(["iPhone 17", "--port", "1430", "--relay", "ws://127.0.0.1:7777", "--no-watch"]).rest).rest)).toEqual({ device: "iPhone 17", extra: ["--no-watch"] });
    expect(() => takePort(["--port"])).toThrow("--port needs a number, as in --port 1430.");
    expect(() => takePort(["--port", "--no-watch"])).toThrow("--port needs a number");
    expect(() => takePort(["--port=1430", "--port", "1431"])).toThrow("one port at a time");
    for (const wrong of ["abc", "80", "65536", "14.5", "0x600"]) expect(() => choosePort(wrong, {}), wrong).toThrow(`--port: "${wrong}" is not a port from 1024 to 65535.`);
  });

  it("is then PC_DEV_PORT, for scripts, which --port overrides", () => {
    expect(choosePort(undefined, { PC_DEV_PORT: "1500" })).toBe(1500);
    expect(choosePort("1430", { PC_DEV_PORT: "1500", PC_TEST_PORT: "14967" })).toBe(1430);
    expect(() => choosePort(undefined, { PC_DEV_PORT: "x" })).toThrow('PC_DEV_PORT: "x" is not a port');
  });

  it("is derived from PC_TEST_PORT when that is set, as in the factory's workers, so that they never collide", () => {
    expect(choosePort(undefined, { PC_TEST_PORT: "14967" })).toBe(24967);
    expect(choosePort(undefined, { PC_TEST_PORT: "14966" })).toBe(24966);
    expect(choosePort(undefined, { PC_TEST_PORT: "14967", PC_DEV_PORT: "1500" })).toBe(1500);
    expect(choosePort(undefined, { PC_TEST_PORT: "" })).toBe(1420);
    expect(() => choosePort(undefined, { PC_TEST_PORT: "60000" })).toThrow("PC_TEST_PORT 60000 leaves no port 10000 above it. Set PC_DEV_PORT.");
  });

  it("is the same for Vite and Tauri: devUrl by --config, and PC_DEV_PORT for the npm run dev that Tauri starts", async () => {
    const config = ["--config", '{"build":{"devUrl":"http://localhost:1500"}}'];
    const desktop = await start("desktop", undefined, computer(), ["--no-watch", "--", "--locked"], undefined, "1500");
    expect(desktop.command).toEqual(["dev", ...config, "--no-watch", "--", "--locked"]);
    expect(desktop.env).toEqual({ PC_DEV_PORT: "1500" });
    expect(desktop.note).toBe("this computer, front end on port 1500");
    const ios = await start("ios", undefined, computer({ env: { PATH: "/bin", PC_TEST_PORT: "14967" } }));
    expect(ios.command).toEqual(["ios", "dev", "iPhone 18 Pro", "--config", '{"build":{"devUrl":"http://localhost:24967"}}']);
    expect(ios.env.PC_DEV_PORT).toBe("24967");
    const android = await start("android", "Pixel_9", computer({ env: { ANDROID_HOME: "/sdk", JAVA_HOME: "/jdk", PC_DEV_PORT: "1501" } }));
    expect(android.command).toEqual(["android", "dev", "Pixel_9", "--config", '{"build":{"devUrl":"http://localhost:1501"}}']);
    // What Tauri's `npm run dev` then does, with that variable and the factory's PC_TEST_PORT.
    const web = await start("web", undefined, computer({ env: { ...desktop.env, PC_TEST_PORT: "14967" } }), ["--host"]);
    expect(web.command).toEqual(["--port", "1500", "--strictPort", "--host"]);
    expect(web.note).toBe("http://localhost:1500");
  });

  it("is checked before anything starts, and the message names what holds it", async () => {
    const lsof = (args: string[]) => (args.includes("-iTCP:1500") ? "p4242\ncnode\n" : args.includes("cwd") ? "p4242\nfcwd\nn/Users/me/other-checkout\n" : null);
    const taken = computer({ portFree: async (number) => number !== 1500, run: (program, args) => (program === "lsof" ? lsof(args) : null) });
    expect(portHolder(taken, 1500)).toBe("node (pid 4242) in /Users/me/other-checkout");
    await expect(start("web", undefined, taken, [], undefined, "1500")).rejects.toThrow(
      "port 1500 is in use by node (pid 4242) in /Users/me/other-checkout, probably another `npm run dev`. Stop that one, or choose another port: --port <n>, or PC_DEV_PORT.",
    );
    expect(await start("web", undefined, taken, [], undefined, "1501")).toBeTruthy();
    // Without lsof (Windows), or when it cannot tell, it says what it can.
    const unknown = computer({ portFree: async () => false });
    expect(portHolder(unknown, 1420)).toBeUndefined();
    await expect(start("desktop", undefined, unknown)).rejects.toThrow("port 1420 is in use, probably another `npm run dev`. Stop that one, or choose another port");
  });

  describe("is named after the program, not its main thread as lsof reports it on Linux", () => {
    // On Linux lsof's command is /proc/<pid>/comm, which Node sets to its main thread's name, and lsof need not list the
    // executable (GitHub's runner, #462). The working folder still comes from lsof.
    type Answers = { lsof?: string; cwd?: string | null; readlink?: string | null; ps?: string | null };
    const holder = ({ lsof = "p4242\ncMainThread\nf21\n", cwd = "p4242\nfcwd\nn/home/me/other-checkout\n", readlink = null, ps = null }: Answers) => {
      const asked: string[] = [];
      const run = (program: string, args: string[]) => {
        asked.push([program, ...args].join(" "));
        if (program === "lsof") return args.includes("-iTCP:1500") ? lsof : args.join(" ") === "-a -p 4242 -d cwd -Fn" ? cwd : null;
        if (program === "readlink") return args[0] === "/proc/4242/exe" ? readlink : null;
        if (program === "ps") return args.join(" ") === "-p 4242 -o args=" ? ps : null;
        return null;
      };
      return { name: portHolder(computer({ run }), 1500), asked };
    };

    it("first from /proc/<pid>/exe, on Linux, even when lsof says MainThread", () => {
      const linux = holder({ readlink: "/usr/local/bin/node\n", ps: "python3 server.py\n" });
      expect(linux.name).toBe("node (pid 4242) in /home/me/other-checkout");
      expect(linux.asked).not.toContain("ps -p 4242 -o args=");
      // A program replaced on disk while it runs.
      expect(holder({ readlink: "/opt/hostedtoolcache/node/22.12.0/x64/bin/node (deleted)\n" }).name).toBe("node (pid 4242) in /home/me/other-checkout");
    });

    it("else from the first word of its command line, as on macOS, or when /proc cannot be read", () => {
      // No /proc (macOS), or one this user may not read: readlink fails.
      expect(holder({ ps: "/usr/local/bin/node /tmp/checkout/node_modules/vite/bin/vite.js --port 1500\n" }).name).toBe("node (pid 4242) in /home/me/other-checkout");
      expect(holder({ readlink: "", ps: "  node scripts/dev.ts web\n" }).name).toBe("node (pid 4242) in /home/me/other-checkout");    });

    it("and only last from lsof's command name, or says it does not know", () => {
      expect(holder({}).name).toBe("MainThread (pid 4242) in /home/me/other-checkout");
      expect(holder({ lsof: "p4242\ncpython3\n", ps: "\n", cwd: null }).name).toBe("python3 (pid 4242)");
      expect(holder({ lsof: "p4242\n", cwd: null }).name).toBe("a program (pid 4242)");
      expect(holder({ lsof: "" }).name).toBeUndefined();
    });
  });

  describe("names the holder's folder from /proc/<pid>/cwd on Linux, as lsof on GitHub's runner does not (#470)", () => {
    type Answers = { procCwd?: string | null; lsofCwd?: string | null };
    const holder = ({ procCwd = null, lsofCwd = null }: Answers) => {
      const asked: string[] = [];
      const run = (program: string, args: string[]) => {
        asked.push([program, ...args].join(" "));
        if (program === "lsof") return args.includes("-iTCP:1500") ? "p4242\ncMainThread\n" : args.join(" ") === "-a -p 4242 -d cwd -Fn" ? lsofCwd : null;
        if (program === "readlink") return args[0] === "/proc/4242/exe" ? "/usr/bin/node\n" : args[0] === "/proc/4242/cwd" ? procCwd : null;
        return null;
      };
      return { name: portHolder(computer({ run }), 1500), asked };
    };

    it("first from /proc/<pid>/cwd, also when lsof gives nothing", () => {
      const linux = holder({ procCwd: "/tmp/peoples-chat-port-one-4u9wDB\n", lsofCwd: "" });
      expect(linux.name).toBe("node (pid 4242) in /tmp/peoples-chat-port-one-4u9wDB");
      expect(linux.asked).not.toContain("lsof -a -p 4242 -d cwd -Fn");
      expect(holder({ procCwd: "/tmp/peoples-chat-port-one-4u9wDB\n", lsofCwd: null }).name).toBe("node (pid 4242) in /tmp/peoples-chat-port-one-4u9wDB");
      // A folder removed while the process runs in it.
      expect(holder({ procCwd: "/tmp/gone (deleted)\n" }).name).toBe("node (pid 4242) in /tmp/gone");
      // /proc wins over lsof when both answer.
      expect(holder({ procCwd: "/home/me/a\n", lsofCwd: "p4242\nfcwd\nn/home/me/b\n" }).name).toBe("node (pid 4242) in /home/me/a");
    });

    it("else from lsof's cwd, as on macOS", () => {
      expect(holder({ lsofCwd: "p4242\nfcwd\nn/Users/me/other-checkout\n" }).name).toBe("node (pid 4242) in /Users/me/other-checkout");
      expect(holder({ procCwd: "", lsofCwd: "p4242\nfcwd\nn/Users/me/other-checkout\n" }).name).toBe("node (pid 4242) in /Users/me/other-checkout");
    });

    it("and says nothing about the folder when neither gives it", async () => {
      expect(holder({}).name).toBe("node (pid 4242)");
      expect(holder({ procCwd: "\n", lsofCwd: "p4242\n" }).name).toBe("node (pid 4242)");
      const run = (program: string, args: string[]) => (program === "lsof" && args.includes("-iTCP:1500") ? "p4242\ncnode\n" : null);
      await expect(start("web", undefined, computer({ portFree: async (n) => n !== 1500, run }), [], undefined, "1500")).rejects.toThrow(
        "port 1500 is in use by node (pid 4242), probably another `npm run dev`. Stop that one, or choose another port: --port <n>, or PC_DEV_PORT.",
      );
    });
  });

  it("is refused for the browser with a device or a relay, and needs the packages", async () => {
    await expect(start("web", "iPhone 17")).rejects.toThrow("the browser takes no device");
    await expect(start("web", undefined, computer(), [], "ws://127.0.0.1:7777")).rejects.toThrow("--relay: the browser has the fake back end");
    await expect(start("web", undefined, computer({ missing: ["node_modules/vite"] }))).rejects.toThrow("Run `npm install`");
  });

  it("is in docs/development.md", () => {
    const docs = read("docs/development.md");
    for (const text of ["npm run dev -- --port 1430", "PC_DEV_PORT=1430 npm run dev:ios", "PC_TEST_PORT", "10000"]) expect(docs).toContain(text);
  });

  // Two real `npm run dev`, as two agents would start them, each in its own checkout. Vite itself refuses a second dev
  // server for one checkout (its command lock), and these stay clear of this checkout's own browser tests.
  describe.skipIf(process.platform === "win32")("of two dev servers at once", () => {
    const servers: ChildProcess[] = [];
    const folders: string[] = [];
    afterEach(async () => {
      for (const server of servers.splice(0)) {
        if (server.exitCode !== null || server.signalCode !== null) continue;
        const ended = new Promise((resolve) => server.on("exit", resolve));
        server.kill("SIGTERM");
        await ended;
      }
      for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
    });

    /** The front end and dev.ts, with this checkout's packages but a Vite cache of its own. */
    const checkout = (name: string) => {
      const folder = realpathSync(mkdtempSync(join(tmpdir(), `peoples-chat-port-${name}-`)));
      folders.push(folder);
      for (const file of ["package.json", "vite.config.ts", "scripts/dev.ts"]) cpSync(file, join(folder, file));
      writeFileSync(join(folder, "index.html"), read("index.html").replace("</body>", `<!-- checkout ${name} --></body>`));
      mkdirSync(join(folder, "node_modules"));
      for (const entry of readdirSync("node_modules")) {
        if (entry !== ".vite") symlinkSync(join(process.cwd(), "node_modules", entry), join(folder, "node_modules", entry));
      }
      return folder;
    };
    const freePort = () =>
      new Promise<number>((resolve) => {
        const probe = createServer().listen(0, "127.0.0.1", () => {
          const { port: number } = probe.address() as AddressInfo;
          probe.close(() => resolve(number));
        });
      });
    const env = () => {
      const { PC_DEV_PORT: _, PC_TEST_PORT: __, ...rest } = process.env;
      return rest;
    };
    const serve = (folder: string, number: number) => {
      const server = spawn(process.execPath, ["scripts/dev.ts", "web", "--port", String(number)], { cwd: folder, env: env(), stdio: ["ignore", "pipe", "pipe"] });
      servers.push(server);
      let output = "";
      server.stdout?.on("data", (chunk) => (output += chunk));
      server.stderr?.on("data", (chunk) => (output += chunk));
      return { server, output: () => output };
    };
    /** Which checkout answers on the port, if one does. */
    const answer = async (number: number) => {
      try {
        const response = await fetch(`http://localhost:${number}/`);
        return /<!-- checkout (\w+) -->/.exec(await response.text())?.[1] ?? `status ${response.status}`;
      } catch {
        return "nothing";
      }
    };

    it("each answers on its own port; a third on a taken one says what holds it, and starts nothing", async () => {
      const first = await freePort();
      let second = await freePort();
      while (second === first) second = await freePort();
      const one = serve(checkout("one"), first);
      const two = serve(checkout("two"), second);
      // What the server said, when it does not answer.
      await expect.poll(async () => ((await answer(first)) === "one" ? "one" : one.output()), { timeout: 100_000 }).toBe("one");
      await expect.poll(async () => ((await answer(second)) === "two" ? "two" : two.output()), { timeout: 100_000 }).toBe("two");
      expect(one.output()).toContain(`dev: web on http://localhost:${first}`);
      expect(two.output()).toContain(`dev: web on http://localhost:${second}`);

      const third = spawnSync(process.execPath, ["scripts/dev.ts", "web", "--port", String(first)], { env: env(), encoding: "utf8" });
      expect([third.status, third.stdout]).toEqual([1, ""]);
      expect(third.stderr).toMatch(new RegExp(`^dev: port ${first} is in use by node \\(pid \\d+\\) in ${folders[0]?.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}, probably another`));

      // They are two servers: when one ends, the other still answers.
      const ended = new Promise((resolve) => one.server.on("exit", resolve));
      one.server.kill("SIGTERM");
      await ended;
      await expect.poll(() => answer(first), { timeout: 30_000 }).toBe("nothing");
      expect(await answer(second)).toBe("two");
      // Vite starting twice, on a Mac where other agents build too.
    }, 240_000);
  });
});

describe("plain-launches.ts", () => {
  const relay = "ws://127.0.0.1:7777";

  it("takes the simulator, the times, the seconds and --relay", () => {
    expect(launchArguments(["booted"], {})).toEqual({ simulator: "booted", times: 10, seconds: 5, relay: undefined });
    expect(launchArguments(["booted", "3", "1", "--relay", relay], {})).toEqual({ simulator: "booted", times: 3, seconds: 1, relay });
    expect(launchArguments(["--relay", relay, "booted"], {})).toEqual({ simulator: "booted", times: 10, seconds: 5, relay });
    expect(launchArguments(["booted"], { PEOPLES_CHAT_RELAY: relay })).toEqual({ simulator: "booted", times: 10, seconds: 5, relay });
    expect(launchArguments(["booted", "--relay", "ws://localhost:1"], { PEOPLES_CHAT_RELAY: relay }).relay).toBe("ws://localhost:1");
    for (const wrong of [[], ["--relay", relay], ["booted", "x"], ["booted", "1", "2", "3"]]) expect(() => launchArguments(wrong, {}), wrong.join(" ")).toThrow("usage:");
    expect(() => launchArguments(["booted", "--relay", "ws://192.168.1.2:7777"], {})).toThrow('--relay: "ws://192.168.1.2:7777" is not on this computer');
    expect(() => launchArguments(["booted"], { PEOPLES_CHAT_RELAY: "wss://relay.example" })).toThrow('PEOPLES_CHAT_RELAY: "wss://relay.example" is not a ws:// address');
  });

  it("gives simctl the relay and no other SIMCTL_CHILD_ variable", () => {
    expect(simctlEnvironment({ PATH: "/bin", SIMCTL_CHILD_OTHER: "1", SIMCTL_CHILD_PEOPLES_CHAT_RELAY: "ws://localhost:1" }, relay)).toEqual({ PATH: "/bin", SIMCTL_CHILD_PEOPLES_CHAT_RELAY: relay });
    expect(simctlEnvironment({ PATH: "/bin", SIMCTL_CHILD_PEOPLES_CHAT_RELAY: relay })).toEqual({ PATH: "/bin" });
  });

  describe.skipIf(process.platform === "win32")("run against a pretend xcrun", () => {
    let folder = "";
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), "peoples-chat-launches-"));
      // Records what simctl got, and answers a launch with a process that is up: this test's.
      writeFileSync(
        join(folder, "xcrun"),
        '#!/bin/sh\necho "$* | relay=${SIMCTL_CHILD_PEOPLES_CHAT_RELAY-none} other=${SIMCTL_CHILD_OTHER-none}" >> "$LOG"\nif [ "$2" = launch ]; then echo "dk.alexandra.peoples.chat: $ALIVE"; fi\n',
        { mode: 0o755 },
      );
    });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    const run = (args: string[]) => {
      const { PEOPLES_CHAT_RELAY: _, ...rest } = process.env;
      const log = join(folder, "log");
      const result = spawnSync(process.execPath, ["scripts/plain-launches.ts", ...args], {
        encoding: "utf8",
        env: { ...rest, PATH: `${folder}:${process.env.PATH}`, LOG: log, ALIVE: String(process.pid), SIMCTL_CHILD_OTHER: "1" },
      });
      return { ...result, log: existsSync(log) ? read(log).trim().split("\n") : [] };
    };

    it("launches with --relay, which reaches simctl as SIMCTL_CHILD_PEOPLES_CHAT_RELAY, and no other such variable", () => {
      const { status, stdout, log } = run(["SIM", "1", "0", "--relay", relay]);
      expect(status).toBe(0);
      expect(stdout).toContain(`relay: ${relay} only`);
      expect(stdout).toContain("1 of 1 stayed up");
      expect(log).toEqual([
        `simctl terminate SIM dk.alexandra.peoples.chat | relay=${relay} other=none`,
        `simctl launch SIM dk.alexandra.peoples.chat | relay=${relay} other=none`,
        `simctl terminate SIM dk.alexandra.peoples.chat | relay=${relay} other=none`,
      ]);
    });

    it("launches without a relay when none is given", () => {
      const { status, log } = run(["SIM", "1", "0"]);
      expect(status).toBe(0);
      expect(log[1]).toBe("simctl launch SIM dk.alexandra.peoples.chat | relay=none other=none");
    });

    it("starts nothing when the relay is not on this computer", () => {
      const { status, stderr, log } = run(["SIM", "1", "0", "--relay", "ws://192.168.1.2:7777"]);
      expect(status).toBe(2);
      expect(stderr.trim()).toBe('plain-launches: --relay: "ws://192.168.1.2:7777" is not on this computer. Use localhost or a loopback address, as in ws://127.0.0.1:7777.');
      expect(log).toEqual([]);
    });
  });
});
