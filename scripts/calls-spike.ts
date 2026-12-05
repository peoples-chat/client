// SPDX-License-Identifier: AGPL-3.0-only
// Builds, tests or runs the calls spike (calls-spike/, docs/calls.md) and says how long the build took.
//
//   npm run calls-spike -- build|test|size [--target <rust target>] [--release]
//   npm run calls-spike -- run [--target ...] -- loopback
//
// The engine is LiveKit's prebuilt libwebrtc. webrtc-sys's build script downloads it from LiveKit's GitHub releases,
// which is what a CI run does. A machine that has the zips unpacked sets PC_WEBRTC_PREBUILT to the folder that holds
// `webrtc-a545de4/<triple>-release/`, and this script points LK_CUSTOM_WEBRTC at the folder for the target, so the build
// needs no network. An LK_CUSTOM_WEBRTC set by hand wins.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

/** The tag webrtc-sys 0.3.55 downloads (webrtc-sys-build's WEBRTC_TAG). */
export const WEBRTC_TAG = "webrtc-a545de4";

/** webrtc-sys-build's `webrtc_triple()`: the prebuilt folder for a Rust target. */
export function webrtcTriple(target: string): string {
  const arch = target.startsWith("aarch64") ? "arm64" : target.startsWith("x86_64") ? "x64" : undefined;
  if (!arch) throw new Error(`no prebuilt libwebrtc for ${target}`);
  if (target.endsWith("apple-ios-sim")) return `ios-simulator-${arch}-release`;
  if (target.endsWith("apple-ios")) return `ios-device-${arch}-release`;
  if (target.includes("apple-darwin")) return `mac-${arch}-release`;
  if (target.includes("android")) return `android-${arch}-release`;
  if (target.includes("windows")) return `win-${arch}-release`;
  if (target.includes("linux")) return `linux-${arch}-release`;
  throw new Error(`no prebuilt libwebrtc for ${target}`);
}

/** The app's Android minSdkVersion (tauri.conf.json): the NDK compilers are named after it. */
const ANDROID_API = 26;

/**
 * The environment for building `target`: LK_CUSTOM_WEBRTC from PC_WEBRTC_PREBUILT when that is set, and for Android the
 * NDK's clang as linker and C++ compiler (webrtc-sys compiles its bridge with the `cc` crate), as Tauri's CLI sets them
 * for the app.
 */
export function spikeEnv(env: NodeJS.ProcessEnv, target: string, host = process.platform): NodeJS.ProcessEnv {
  const out = { ...env };
  if (!out.LK_CUSTOM_WEBRTC && out.PC_WEBRTC_PREBUILT) {
    out.LK_CUSTOM_WEBRTC = join(out.PC_WEBRTC_PREBUILT, WEBRTC_TAG, webrtcTriple(target));
  }
  if (target.includes("android") && out.NDK_HOME) {
    const prebuilt = { darwin: "darwin-x86_64", win32: "windows-x86_64" }[host as string] ?? "linux-x86_64";
    const bin = join(out.NDK_HOME, "toolchains", "llvm", "prebuilt", prebuilt, "bin");
    const clang = target.replace(/^armv7/, "armv7a") + ANDROID_API;
    const underscored = target.replaceAll("-", "_");
    out[`CARGO_TARGET_${underscored.toUpperCase()}_LINKER`] ??= join(bin, `${clang}-clang`);
    out[`CC_${underscored}`] ??= join(bin, `${clang}-clang`);
    out[`CXX_${underscored}`] ??= join(bin, `${clang}-clang++`);
    out[`AR_${underscored}`] ??= join(bin, "llvm-ar");
    out.ANDROID_NDK_HOME ??= out.NDK_HOME;
  }
  return out;
}

export function hostTarget(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  return `${arch}-unknown-linux-gnu`;
}

function main(argv: string[]): number {
  const split = argv.indexOf("--");
  const [ours, rest] = split < 0 ? [argv, []] : [argv.slice(0, split), argv.slice(split + 1)];
  const [command = "test", ...flags] = ours;
  const targetAt = flags.indexOf("--target");
  const target = targetAt >= 0 ? (flags[targetAt + 1] as string) : hostTarget();
  const release = flags.includes("--release");
  // Other flags are cargo's, such as `--no-run`.
  const passed = flags.filter((flag, i) => flag !== "--target" && (targetAt < 0 || i !== targetAt + 1));
  const manifest = join(import.meta.dirname, "..", "calls-spike", "Cargo.toml");
  const cargoFlags = ["--manifest-path", manifest, "--target", target, ...passed];
  const env = spikeEnv(process.env, target);
  const cargo = (args: string[]) => spawnSync("cargo", args, { env, stdio: "inherit" }).status ?? 1;

  if (command === "size") {
    const binary = join(import.meta.dirname, "..", "calls-spike", "target", target, release ? "release" : "debug", "calls-spike");
    console.log(`${binary}: ${(statSync(binary).size / 1024 / 1024).toFixed(1)} MiB`);
    return 0;
  }
  const args = { build: ["build"], test: ["test"], run: ["run", "-q"] }[command];
  if (!args) {
    console.error("usage: npm run calls-spike -- build|test|run|size [--target <rust target>] [--release] [-- args]");
    return 2;
  }
  const started = Date.now();
  const status = cargo([...args, ...cargoFlags, ...(rest.length ? ["--", ...rest] : [])]);
  if (command === "build") console.error(`calls-spike: ${target} built in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return status;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
