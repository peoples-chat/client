// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/build.ts, the installable builds: what they build, how they are named and signed, and that a release build has
// its front end inside and no dev server address. No test builds the app; docs/release/README.md says what was run.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build as viteBuild } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import {
  AD_HOC,
  containsDevUrl,
  debugKey,
  devUrl,
  GOOGLE_SERVICES,
  googleServicesPackages,
  isRelayHint,
  makeDebugKeyArgs,
  newestBuildTools,
  NO_DEV_URL,
  OUTPUT,
  planAndroid,
  planMacos,
  planPush,
  pushRelays,
  signSteps,
} from "../scripts/build";
import type { System } from "../scripts/dev";
import { identifier } from "../scripts/tauri-config";
import { readVersion } from "../scripts/version";

const read = (path: string) => readFileSync(path, "utf8");
const root = process.cwd();
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const scripts: Record<string, string> = JSON.parse(read("package.json")).scripts;
const version = readVersion(root);
/** Each `--config` given to tauri. */
const configs = (args: string[]) => args.flatMap((arg, index) => (args[index - 1] === "--config" ? [JSON.parse(arg)] : []));

const computer = (changes: Partial<System> & { missing?: string[] } = {}): System => {
  const { missing = [], ...rest } = changes;
  return {
    platform: "darwin",
    arch: "arm64",
    home: "/home",
    root: "/app",
    env: { ANDROID_HOME: "/sdk", JAVA_HOME: "/jdk" },
    exists: (path) => !missing.some((part) => path.includes(part)),
    read: () => 'ndkVersion = "29.0.1"',
    which: () => true,
    run: (program) => (program === "rustc" ? "/rust/lib\n" : ""),
    portFree: async () => true,
    ...rest,
  };
};

describe("the commands", () => {
  it("are npm run build:macos and build:android", () => {
    expect(scripts["build:macos"]).toBe("node scripts/build.ts macos");
    expect(scripts["build:android"]).toBe("node scripts/build.ts android");
  });

  it("put what they make in dist-app/, which git ignores", () => {
    expect(OUTPUT).toBe("dist-app");
    expect(execFileSync("git", ["check-ignore", "dist-app/peoples.chat_0.1.0_arm64.apk"], { encoding: "utf8" }).trim()).toBe(
      "dist-app/peoples.chat_0.1.0_arm64.apk",
    );
  });
});

describe("macOS", () => {
  const build = planMacos(computer(), version);

  it("is a release build of the .app and the .dmg for Apple silicon", () => {
    expect(build.tauri.slice(0, 5)).toEqual(["build", "--target", "aarch64-apple-darwin", "--bundles", "app,dmg"]);
    expect(build.tauri).not.toContain("--debug");
    expect(build.tauri).not.toContain("dev");
    // No Finder scripting, which fails without a person at the screen.
    expect(build.env).toEqual({ CI: "true", PC_PUSH_SERVER_PUBKEY_HEX: "", PC_PUSH_RELAY_HINT: "" });
  });

  it("is signed ad hoc, without a team", () => {
    expect(configs(build.tauri)).toEqual([{ ...NO_DEV_URL, ...AD_HOC }]);
    expect(AD_HOC.bundle.macOS.signingIdentity).toBe("-");
    expect(build.tauri).not.toContain("--no-sign");
  });

  it("has the version in its file names", () => {
    expect(build.named).toEqual({ app: `peoples.chat_${version}_aarch64.app`, dmg: `peoples.chat_${version}_aarch64.dmg` });
    expect(build.made.dmg).toBe(`src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/peoples.chat_${version}_aarch64.dmg`);
    expect(build.made.app).toBe(`src-tauri/target/aarch64-apple-darwin/release/bundle/macos/${conf.productName}.app`);
  });

  it("needs a Mac with Apple silicon, and the tools", () => {
    expect(() => planMacos(computer({ arch: "x64" }), version)).toThrow("Apple silicon");
    expect(() => planMacos(computer({ platform: "linux" }), version)).toThrow("Apple silicon");
    expect(() => planMacos(computer({ missing: ["@tauri-apps/cli"] }), version)).toThrow("npm install");
    expect(() => planMacos(computer({ missing: ["/rust/lib"] }), version)).toThrow("rustup target add aarch64-apple-darwin");
  });
});

describe("Android", () => {
  const build = planAndroid(computer(), version);

  it("is a release APK for arm64", () => {
    expect(build.tauri.slice(0, 6)).toEqual(["android", "build", "--ci", "--apk", "--target", "aarch64"]);
    expect(build.tauri).not.toContain("--debug");
    expect(build.made.apk).toBe("src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk");
    expect(build.named.apk).toBe(`peoples.chat_${version}_arm64.apk`);
  });

  it("is built with the SDK, NDK and Java of the development setup", () => {
    expect(build.env).toEqual({
      ANDROID_HOME: "/sdk",
      NDK_HOME: "/sdk/ndk/29.0.1",
      JAVA_HOME: "/jdk",
      PC_PUSH_SERVER_PUBKEY_HEX: "",
      PC_PUSH_RELAY_HINT: "",
    });
    expect(() => planAndroid(computer({ missing: ["/sdk"] }), version)).toThrow("Android SDK");
  });

  it("is aligned, signed with the debug key, and checked", () => {
    const key = debugKey("/home");
    expect(key).toEqual({ store: "/home/.android/debug.keystore", alias: "androiddebugkey", password: "android" });
    const steps = signSteps("/tools", "in.apk", "aligned.apk", "out.apk", key.store);
    expect(steps.map(({ program, args }) => [program, args[0]])).toEqual([
      ["/tools/zipalign", "-f"],
      ["/tools/apksigner", "sign"],
      ["/tools/apksigner", "verify"],
    ]);
    expect(steps[1]!.args).toEqual(expect.arrayContaining(["--ks", key.store, "--ks-key-alias", "androiddebugkey", "--out", "out.apk", "aligned.apk"]));
    // As Gradle makes it when it is missing.
    expect(makeDebugKeyArgs(key.store)).toEqual(expect.arrayContaining(["-alias", "androiddebugkey", "-storepass", "android", "-dname", "CN=Android Debug,O=Android,C=US"]));
  });

  it("uses the newest build tools", () => {
    expect(newestBuildTools(["34.0.0", "36.1.0", "9.0.0", "36.0.0", "37.0.0-rc1", ".DS_Store"])).toBe("36.1.0");
    expect(newestBuildTools([])).toBeUndefined();
  });
});

describe("push (#1088)", () => {
  const KEY = "73a4996bd18de19f6ac5f6ad42f5f2671eba6e5b739ea9695f07b00b0693fc04";
  const RELAY = "wss://relay.peoples.chat";
  const firebase = (...packages: string[]) =>
    JSON.stringify({ client: packages.map((name) => ({ client_info: { android_client_info: { package_name: name } } })) });
  /** This checkout, with the given settings and, unless `file` is null, Firebase's file. */
  const phone = (env: Record<string, string | undefined>, file: string | null = firebase(conf.identifier)) =>
    computer({
      root,
      env: { ANDROID_HOME: "/sdk", JAVA_HOME: "/jdk", ...env },
      exists: (path) => (path.endsWith("google-services.json") ? file !== null : !path.includes("missing")),
      read: (path) => (path.endsWith("google-services.json") ? file! : path.endsWith(".rs") ? read(path) : 'ndkVersion = "29.0.1"'),
    });
  const tauriArgs = (env: Record<string, string | undefined>, file?: string | null) => planAndroid(phone(env, file), version).tauri;

  it("is left out by default: no feature, and no server for cargo even if the build machine has one in its environment", () => {
    for (const build of [planAndroid(phone({}), version), planMacos(phone({}), version)]) {
      expect(build.tauri).not.toContain("--features");
      expect(build.tauri.join(" ")).not.toContain("push");
      expect(build.env).toMatchObject({ PC_PUSH_SERVER_PUBKEY_HEX: "", PC_PUSH_RELAY_HINT: "" });
    }
    // Blank counts as unset, as in White Noise's PushServerConfig.
    expect(planPush(phone({ PC_PUSH_SERVER_PUBKEY_HEX: "  ", PC_PUSH_RELAY_HINT: "" }), "android").tauri).toEqual([]);
  });

  it("is in an Android build given both, with the feature, the key in lower case and the relay", () => {
    const build = planAndroid(phone({ PC_PUSH_SERVER_PUBKEY_HEX: ` ${KEY.toUpperCase()} `, PC_PUSH_RELAY_HINT: RELAY }), version);
    expect(build.tauri.slice(-2)).toEqual(["--features", "push"]);
    expect(build.env).toMatchObject({ PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: RELAY });
  });

  it("fails a build that has one without the other", () => {
    expect(() => tauriArgs({ PC_PUSH_SERVER_PUBKEY_HEX: KEY })).toThrow("PC_PUSH_RELAY_HINT is not set");
    expect(() => tauriArgs({ PC_PUSH_RELAY_HINT: RELAY })).toThrow("PC_PUSH_SERVER_PUBKEY_HEX is not set");
  });

  it("fails a key that is not 64 hexadecimal characters", () => {
    for (const key of ["a".repeat(63), "a".repeat(65), "g".repeat(64), `npub1${"a".repeat(59)}`]) {
      expect(() => tauriArgs({ PC_PUSH_SERVER_PUBKEY_HEX: key, PC_PUSH_RELAY_HINT: RELAY }), key).toThrow("64 hexadecimal");
    }
  });

  it("fails a relay that is not wss, or that the app would replace with another", () => {
    for (const relay of ["ws://relay.peoples.chat", "https://relay.peoples.chat", "relay.peoples.chat", "wss://user@relay.peoples.chat", "wss://relay.peoples.chat#x"]) {
      expect(() => tauriArgs({ PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: relay }), relay).toThrow("wss://");
    }
    expect(() => tauriArgs({ PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: "wss://relay.example" })).toThrow("one of the app's relays");
    for (const relay of pushRelays(root)) {
      expect(tauriArgs({ PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: `${relay.toUpperCase()}/` })).toContain("push");
    }
  });

  it("knows the relays the app accepts, and our own is among them", () => {
    expect(pushRelays(root)).toEqual(["wss://relay.us.whitenoise.chat", "wss://relay.eu.whitenoise.chat", RELAY]);
    expect(read("src-tauri/src/runtime/deployment.rs")).toContain(`pub const PUSH_RELAY_HINT: &str = "${RELAY}";`);
    expect(isRelayHint("wss://relay.example/nostr?x=1")).toBe(true);
    expect(isRelayHint("not a url")).toBe(false);
  });

  it("needs Firebase's file with an Android client for the app, as White Noise's production packaging does", () => {
    const both = { PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: RELAY };
    expect(GOOGLE_SERVICES).toBe("src-tauri/gen/android/app/google-services.json");
    expect(() => tauriArgs(both, null)).toThrow(`needs ${GOOGLE_SERVICES}`);
    expect(() => tauriArgs(both, firebase("dev.example.other"))).toThrow(`no Android client for ${conf.identifier}`);
    expect(() => tauriArgs(both, "{")).toThrow("is not JSON");
    expect(tauriArgs(both, firebase("dev.example.other", conf.identifier))).toContain("push");
    expect(googleServicesPackages("{}")).toEqual([]);
  });

  it("is never in the macOS build, which says so instead of leaving it out unnoticed", () => {
    expect(() => planMacos(phone({ PC_PUSH_SERVER_PUBKEY_HEX: KEY, PC_PUSH_RELAY_HINT: RELAY }), version)).toThrow("macOS build has no push");
    expect(() => planMacos(phone({ PC_PUSH_RELAY_HINT: RELAY }), version)).toThrow("PC_PUSH_RELAY_HINT is set");
  });

  it("keeps Firebase's file out of git, where the Gradle project finds it", () => {
    expect(execFileSync("git", ["check-ignore", GOOGLE_SERVICES], { encoding: "utf8" }).trim()).toBe(GOOGLE_SERVICES);
    expect(read("src-tauri/gen/android/app/build.gradle.kts")).toContain('if (file("google-services.json").exists())');
  });
});

describe("identifiers and version", () => {
  it("are dk.alexandra.peoples.chat on every platform and in the keychain", () => {
    expect(conf.identifier).toBe("dk.alexandra.peoples.chat");
    expect(conf.productName).toBe("peoples.chat");
    const phone = conf.identifier;
    expect([identifier(root, "android"), identifier(root, "ios"), identifier(root, "macos")]).toEqual([phone, phone, phone]);
    const gradle = read("src-tauri/gen/android/app/build.gradle.kts");
    expect(gradle).toContain(`applicationId = "${phone}"`);
    expect(gradle).toContain(`namespace = "${phone}"`);
    expect(read("src-tauri/gen/apple/project.yml")).toContain(`PRODUCT_BUNDLE_IDENTIFIER: ${phone}`);
    // The keychain service is the app's id on every platform; the one before #1041 is still read (runtime/legacy_id.rs).
    const deployment = read("src-tauri/src/runtime/deployment.rs");
    expect(deployment).toContain(`pub const APP_ID: &str = "${conf.identifier}";`);
    expect(deployment).toContain("pub const KEYCHAIN_SERVICE: &str = APP_ID;");
  });

  it("is one version in every file, the one in the file names, and Android's comes from Tauri", () => {
    expect(version).toBe(JSON.parse(read("package.json")).version);
    expect(conf.version).toBe(version);
    expect(read("src-tauri/gen/android/app/build.gradle.kts")).toContain('versionName = tauriProperties.getProperty("tauri.android.versionName"');
  });
});

describe("no dev server in a release build", () => {
  it("takes the front end from the built dist/, made before each build", () => {
    expect(conf.build.frontendDist).toBe("../dist");
    expect(conf.build.beforeBuildCommand).toBe("npm run build");
    expect(devUrl(root)).toBe("http://localhost:1420");
    // Only tauri dev uses these.
    expect(conf.build.beforeDevCommand).toBe("npm run dev");
  });

  it("leaves the dev server's address out of the configuration built into the app, on both", () => {
    expect(NO_DEV_URL).toEqual({ build: { devUrl: null } });
    for (const build of [planMacos(computer(), version), planAndroid(computer(), version)]) {
      // One patch: Tauri merges several into one first, and a null then removes the key from that, not from the file.
      const [patch, ...more] = configs(build.tauri);
      expect(more).toEqual([]);
      expect(patch.build).toEqual({ devUrl: null });
    }
  });

  it("leaves it out of every release build of the CI workflow too, and only debug builds keep it", () => {
    const builds = read(".github/workflows/build.yml").split("\n").filter((line) => /npm run tauri -- (\w+ )?build /.test(line));
    expect(builds.length).toBe(6);
    for (const line of builds) {
      // One patch per build, which may carry more than this (the App Store build's oldest macOS): what counts is that it
      // removes the dev server's address.
      const patches = [...line.matchAll(/--config '([^']*)'/g)].map(
        (match) => JSON.parse(match[1] ?? "null") as { build?: { devUrl?: unknown } } | null,
      );
      const patched = patches.length === 1 && patches[0]?.build?.devUrl === NO_DEV_URL.build.devUrl;
      expect([line.trim(), patched]).toEqual([line.trim(), !line.includes("--debug")]);
    }
  });

  it("finds the dev server's address in a file, with or without the slash", () => {
    const url = devUrl(root);
    expect(containsDevUrl(Buffer.from(`xx\0${url}/\0yy`), url)).toBe(true);
    expect(containsDevUrl(Buffer.from(`xx\0${url}\0yy`), `${url}/`)).toBe(true);
    expect(containsDevUrl(Buffer.from("tauri://localhost ipc://localhost http://localhost:1421"), url)).toBe(false);
  });

  describe("the built front end", () => {
    const out = mkdtempSync(join(tmpdir(), "peoples-chat-dist-"));
    afterAll(() => rmSync(out, { recursive: true, force: true }));

    it("has no address of the dev server", async () => {
      await viteBuild({ root, logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
      const files = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((file) => statSync(join(out, file)).isFile());
      expect(files).toContain("index.html");
      const found = files.filter((file) => containsDevUrl(readFileSync(join(out, file)), devUrl(root)) || readFileSync(join(out, file), "utf8").includes(":1420"));
      expect(found).toEqual([]);
    });
  });
});
