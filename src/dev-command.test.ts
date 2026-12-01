// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/dev.ts: which device it chooses, what it says, and that nothing else starts a simulator. No test starts one.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  chooseAndroid,
  chooseSimulator,
  parseAdbDevices,
  parseArguments,
  parseAvds,
  parseSimulators,
  plan,
  type System,
} from "../scripts/dev";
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
const start = (platform: string, device?: string, system = computer(), extra: string[] = []) => plan(platform, device, extra, system);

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
  for (const text of ["npm run dev`", "npm run dev:desktop", "npm run dev:ios", "npm run dev:android", "scripts/setup.sh", "rustup target add aarch64-apple-ios-sim", "rustup target add aarch64-linux-android", "JAVA_HOME", "NDK_HOME", "ANDROID_HOME", "1420"]) {
    expect(docs).toContain(text);
  }
  expect(read("README.md")).toContain("docs/development.md");
  for (const [, path = ""] of docs.matchAll(/\]\(([^)#]+)\)/g)) if (!path.startsWith("http")) expect(existsSync(join("docs", path))).toBe(true);
});
