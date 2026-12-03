// SPDX-License-Identifier: AGPL-3.0-only
// Release builds to install by hand, with the front end inside the app: `node scripts/build.ts macos|android`.
// macOS: `.app` and `.dmg` for Apple silicon, ad-hoc signed. Android: an arm64 APK, signed with the debug key.
// Both go to dist-app/, with the version in the name. See docs/release/README.md.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { androidTools, checkCommon, checkTarget, DevError, type System, thisComputer } from "./dev.ts";
import { readVersion } from "./version.ts";

export const OUTPUT = "dist-app";
const PRODUCT = "peoples.chat";

/** The address `tauri dev` serves the front end from: a release build must not contain it. */
export function devUrl(root: string): string {
  return JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).build.devUrl;
}

/** Whether `bytes` contain the address, with or without its last slash. */
export function containsDevUrl(bytes: Buffer, url: string): boolean {
  return bytes.includes(url.replace(/\/$/, ""));
}

export interface Step {
  program: string;
  args: string[];
  env?: Record<string, string>;
}

export interface Build {
  /** `tauri` and its arguments, run through with-tools.ts. */
  tauri: string[];
  env: Record<string, string>;
  /** Where Tauri leaves what it made, from the repository's root. */
  made: Record<string, string>;
  /** Where each goes in dist-app/. */
  named: Record<string, string>;
}

/** The ad-hoc build's entitlements, from src-tauri/ (where Tauri resolves the path). */
export const MACOS_ENTITLEMENTS = "src-tauri/Entitlements.adhoc.plist";

/** `-` is an ad-hoc signature: no certificate, so no team. The bundler then signs the app inside the `.dmg` too.
 *  The hardened runtime stays on, so the app gets the microphone only with the audio-input entitlement. */
export const AD_HOC = { bundle: { macOS: { signingIdentity: "-", entitlements: "Entitlements.adhoc.plist" } } };

/** A merge patch on tauri.conf.json: null removes the dev server's address. A release build never loads it, but Tauri
 *  would otherwise keep the whole configuration, address and all, in the binary. */
export const NO_DEV_URL = { build: { devUrl: null } };

export function planMacos(system: System, version: string): Build {
  if (system.platform !== "darwin" || system.arch !== "arm64") throw new DevError("the macOS build needs a Mac with Apple silicon.");
  checkCommon(system);
  const target = "aarch64-apple-darwin";
  checkTarget(system, target);
  const bundle = `src-tauri/target/${target}/release/bundle`;
  return {
    tauri: ["build", "--target", target, "--bundles", "app,dmg", "--config", JSON.stringify({ ...NO_DEV_URL, ...AD_HOC })],
    // Otherwise the bundler asks Finder by AppleScript to arrange the .dmg's window, which times out when nobody is at the
    // screen or the terminal may not control Finder. The .dmg then has the app and the link to Applications, unarranged.
    env: { CI: "true" },
    made: { app: `${bundle}/macos/${PRODUCT}.app`, dmg: `${bundle}/dmg/${PRODUCT}_${version}_aarch64.dmg` },
    named: { app: `${PRODUCT}_${version}_aarch64.app`, dmg: `${PRODUCT}_${version}_aarch64.dmg` },
  };
}

export function planAndroid(system: System, version: string): Build {
  checkCommon(system);
  const { env } = androidTools(system);
  checkTarget(system, "aarch64-linux-android");
  return {
    tauri: ["android", "build", "--ci", "--apk", "--target", "aarch64", "--config", JSON.stringify(NO_DEV_URL)],
    env,
    made: { apk: "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk" },
    named: { apk: `${PRODUCT}_${version}_arm64.apk` },
  };
}

/** The Android SDK's newest build tools, for zipalign and apksigner. */
export function newestBuildTools(versions: string[]): string | undefined {
  const parts = (version: string) => version.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  return versions
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      return (y[0]! - x[0]!) || (y[1]! - x[1]!) || (y[2]! - x[2]!);
    })[0];
}

/** The key Android Studio and Gradle sign debug builds with. Gradle makes it on its first debug build; else we do. */
export function debugKey(home: string) {
  return { store: join(home, ".android", "debug.keystore"), alias: "androiddebugkey", password: "android" };
}

/** `keytool` arguments that make the key as Gradle would. */
export function makeDebugKeyArgs(store: string): string[] {
  const { alias, password } = debugKey("");
  return [
    "-genkeypair", "-keystore", store, "-storetype", "PKCS12", "-storepass", password, "-keypass", password,
    "-alias", alias, "-dname", "CN=Android Debug,O=Android,C=US", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
  ];
}

/** zipalign, then apksigner with the debug key, then a check that it is signed. */
export function signSteps(tools: string, unsigned: string, aligned: string, signed: string, store: string): Step[] {
  const { alias, password } = debugKey("");
  return [
    { program: join(tools, "zipalign"), args: ["-f", "-p", "4", unsigned, aligned] },
    {
      program: join(tools, "apksigner"),
      args: ["sign", "--ks", store, "--ks-key-alias", alias, "--ks-pass", `pass:${password}`, "--key-pass", `pass:${password}`, "--out", signed, aligned],
    },
    { program: join(tools, "apksigner"), args: ["verify", "--print-certs", signed] },
  ];
}

// Running

function run({ program, args, env }: Step, root: string, extra: Record<string, string> = {}): string {
  const { status, stdout, stderr, error } = spawnSync(program, args, {
    cwd: root,
    env: { ...process.env, ...extra, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status !== 0) throw new DevError(`${program} ${args.join(" ")} failed: ${error?.message ?? stderr.trim()}`);
  return stdout;
}

function tauri(root: string, build: Build) {
  const { status } = spawnSync(process.execPath, [join(root, "scripts/with-tools.ts"), process.execPath, join(root, "node_modules/@tauri-apps/cli/tauri.js"), ...build.tauri], {
    cwd: root,
    env: { ...process.env, ...build.env },
    stdio: "inherit",
  });
  if (status !== 0) throw new DevError(`tauri ${build.tauri.join(" ")} failed`);
  for (const path of Object.values(build.made)) {
    if (!existsSync(join(root, path))) throw new DevError(`the build made no ${path}`);
  }
}

function noDevUrl(file: string, url: string) {
  if (containsDevUrl(readFileSync(file), url)) throw new DevError(`${file} contains ${url}: it would load the front end from a dev server`);
}

/** The macOS app's own keys, which tauri.conf.json's bundle.macOS.infoPlist names. */
export const MACOS_INFO_PLIST = "src-tauri/Info.macos.plist";

/** The keys of src-tauri/Info.macos.plist the packaged app's Info.plist lacks, or has with another value. */
export function missingBundleKeys(packaged: Record<string, unknown>, wanted: Record<string, unknown>): string[] {
  return Object.keys(wanted).filter((key) => JSON.stringify(packaged[key]) !== JSON.stringify(wanted[key]));
}

function plistJson(root: string, path: string): Record<string, unknown> {
  return JSON.parse(run({ program: "plutil", args: ["-convert", "json", "-o", "-", path] }, root));
}

/** A property list given as text, as `codesign -d --entitlements - --xml` prints it. */
function plistJsonOf(root: string, text: string): Record<string, unknown> {
  const { status, stdout, stderr } = spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { cwd: root, input: text, encoding: "utf8" });
  if (status !== 0) throw new DevError(`plutil could not read the signed entitlements: ${stderr.trim()}`);
  return JSON.parse(stdout);
}

function macos(system: System, version: string): string[] {
  const build = planMacos(system, version);
  tauri(system.root, build);
  const app = join(system.root, OUTPUT, build.named.app!);
  const dmg = join(system.root, OUTPUT, build.named.dmg!);
  rmSync(app, { recursive: true, force: true });
  cpSync(join(system.root, build.made.app!), app, { recursive: true, verbatimSymlinks: true });
  cpSync(join(system.root, build.made.dmg!), dmg);
  noDevUrl(join(app, "Contents/MacOS/peoples-chat"), devUrl(system.root));
  // Without NSMicrophoneUsageDescription macOS refuses the microphone, or ends the app, when a voice message starts.
  const missing = missingBundleKeys(plistJson(system.root, join(app, "Contents/Info.plist")), plistJson(system.root, MACOS_INFO_PLIST));
  if (missing.length > 0) throw new DevError(`${app} lacks ${missing.join(", ")} of ${MACOS_INFO_PLIST}`);
  run({ program: "codesign", args: ["--verify", "--deep", "--strict", app] }, system.root);
  // codesign -d writes to standard error.
  const details = spawnSync("codesign", ["-dv", app], { encoding: "utf8" }).stderr;
  if (!/Signature=adhoc/.test(details)) throw new DevError(`${app} is not ad-hoc signed:\n${details}`);
  // Without com.apple.security.device.audio-input the hardened runtime refuses the microphone, prompt and all.
  const signed = run({ program: "codesign", args: ["-d", "--entitlements", "-", "--xml", app] }, system.root);
  const lacking = missingBundleKeys(signed.trim() ? plistJsonOf(system.root, signed) : {}, plistJson(system.root, MACOS_ENTITLEMENTS));
  if (lacking.length > 0) throw new DevError(`${app} is signed without ${lacking.join(", ")} of ${MACOS_ENTITLEMENTS}`);
  run({ program: "hdiutil", args: ["verify", dmg] }, system.root);
  return [app, dmg];
}

function android(system: System, version: string): string[] {
  const build = planAndroid(system, version);
  const { ANDROID_HOME: sdk = "", JAVA_HOME: java = "" } = build.env;
  const versions = existsSync(join(sdk, "build-tools")) ? readdirSync(join(sdk, "build-tools")) : [];
  const newest = newestBuildTools(versions);
  if (!newest) throw new DevError("the Android SDK has no build tools. Install them with Android Studio's SDK Manager.");
  const tools = join(sdk, "build-tools", newest);
  tauri(system.root, build);

  const unsigned = join(system.root, build.made.apk!);
  const library = spawnSync("unzip", ["-p", unsigned, "lib/arm64-v8a/libpeoples_chat_lib.so"], { maxBuffer: 1024 * 1024 * 1024 });
  if (library.status !== 0 || library.stdout.length === 0) throw new DevError(`${unsigned} has no arm64 library`);
  if (containsDevUrl(library.stdout, devUrl(system.root))) throw new DevError(`the APK's library contains ${devUrl(system.root)}`);

  const { store } = debugKey(system.home);
  if (!existsSync(store)) {
    mkdirSync(join(system.home, ".android"), { recursive: true });
    run({ program: join(java, "bin", "keytool"), args: makeDebugKeyArgs(store) }, system.root);
  }
  const work = mkdtempSync(join(tmpdir(), "peoples-chat-apk-"));
  const signed = join(system.root, OUTPUT, build.named.apk!);
  try {
    for (const step of signSteps(tools, unsigned, join(work, "aligned.apk"), signed, store)) {
      console.log(run(step, system.root, { JAVA_HOME: java }).trim());
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return [signed];
}

async function main() {
  const [platform, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (platform !== "macos" && platform !== "android")) {
    throw new DevError("usage: node scripts/build.ts macos|android");
  }
  const system = thisComputer();
  const version = readVersion(system.root);
  // The Odin compiler MDK needs, into .tools/: a clean checkout has none. Does nothing when it is there.
  const setup = spawnSync("bash", [join(system.root, "scripts/setup.sh")], { cwd: system.root, stdio: "inherit" });
  if (setup.status !== 0) throw new DevError("scripts/setup.sh failed");
  mkdirSync(join(system.root, OUTPUT), { recursive: true });
  const made = platform === "macos" ? macos(system, version) : android(system, version);
  console.log(`build: ${platform} ${version}\n${made.map((file) => `  ${file}`).join("\n")}`);
}

if (process.argv[1]?.endsWith("scripts/build.ts")) {
  main().catch((error) => {
    if (!(error instanceof DevError)) throw error;
    console.error(`build: ${error.message}`);
    process.exit(1);
  });
}
