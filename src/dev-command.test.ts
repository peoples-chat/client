// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/dev.ts: which device it chooses, what it says, and that nothing else starts a simulator. No test starts one.
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chooseAndroid,
  chooseSimulator,
  groupMembers,
  localRelay,
  parseAdbDevices,
  parseArguments,
  parseAvds,
  parseSimulators,
  plan,
  type System,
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
const start = (platform: string, device?: string, system = computer(), extra: string[] = [], relay?: string) => plan(platform, device, extra, system, relay);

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
      expect(command).toEqual(["ios", "dev", "iPhone 17 Pro"]);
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
    expect((await start("desktop")).command).toEqual(["dev"]);
    await expect(start("desktop", "iPhone 17")).rejects.toThrow("the desktop takes no device");
  });

  it("is tauri ios dev with the chosen simulator", async () => {
    const { command, env, note } = await start("ios", undefined, computer({ env: { PATH: "/bin" } }), ["--no-watch"]);
    expect(command).toEqual(["ios", "dev", "iPhone 18 Pro", "--no-watch"]);
    expect(note).toBe("iPhone 18 Pro (iOS 27.2), F");
    expect(env).toEqual({ PC_SIMULATOR: "F", PATH: "/app/scripts/simulator-only:/bin" });
  });

  it("is tauri android dev, with the SDK, NDK and Java it found", async () => {
    const { command, env } = await start("android", undefined, computer({ env: { JAVA_HOME: "/jdk" }, home: "/home", output: { "/home/Library/Android/sdk/platform-tools/adb": "", "/home/Library/Android/sdk/emulator/emulator": "Pixel_9\n" } }));
    expect(command).toEqual(["android", "dev", "Pixel_9"]);
    expect(env).toEqual({ ANDROID_HOME: "/home/Library/Android/sdk", NDK_HOME: "/home/Library/Android/sdk/ndk/29.0.1", JAVA_HOME: "/jdk" });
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
    const child = spawn(process.execPath, args, { cwd: root, stdio: "ignore", env: { ...rest, ...env } as NodeJS.ProcessEnv });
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
  for (const name of Object.keys(scripts).filter((name) => !name.startsWith("dev:"))) expect(scripts[name]).not.toMatch(/dev\.ts|dev:/);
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
    expect(command).toEqual(["ios", "dev", "iPhone 18 Pro", "--no-watch"]);
    expect(env).toEqual({ PC_SIMULATOR: "F", PATH: "/app/scripts/simulator-only:/bin", SIMCTL_CHILD_PEOPLES_CHAT_RELAY: relay });
    expect(note).toBe(`iPhone 18 Pro (iOS 27.2), F, with the relay ${relay} only`);
  });

  it("is PEOPLES_CHAT_RELAY on the desktop, and nothing without it", async () => {
    expect((await start("desktop", undefined, computer(), [], relay)).env).toEqual({ PEOPLES_CHAT_RELAY: relay });
    expect((await start("desktop")).env).toEqual({});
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
        '#!/bin/sh\necho "$* | relay=${SIMCTL_CHILD_PEOPLES_CHAT_RELAY-none} other=${SIMCTL_CHILD_OTHER-none}" >> "$LOG"\nif [ "$2" = launch ]; then echo "chat.peoples.app: $ALIVE"; fi\n',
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
        `simctl terminate SIM chat.peoples.app | relay=${relay} other=none`,
        `simctl launch SIM chat.peoples.app | relay=${relay} other=none`,
        `simctl terminate SIM chat.peoples.app | relay=${relay} other=none`,
      ]);
    });

    it("launches without a relay when none is given", () => {
      const { status, log } = run(["SIM", "1", "0"]);
      expect(status).toBe(0);
      expect(log[1]).toBe("simctl launch SIM chat.peoples.app | relay=none other=none");
    });

    it("starts nothing when the relay is not on this computer", () => {
      const { status, stderr, log } = run(["SIM", "1", "0", "--relay", "ws://192.168.1.2:7777"]);
      expect(status).toBe(2);
      expect(stderr.trim()).toBe('plain-launches: --relay: "ws://192.168.1.2:7777" is not on this computer. Use localhost or a loopback address, as in ws://127.0.0.1:7777.');
      expect(log).toEqual([]);
    });
  });
});
