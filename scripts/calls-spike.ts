// SPDX-License-Identifier: AGPL-3.0-only
// Builds, tests or runs the calls spike (calls-spike/, docs/calls.md) and says how long the build took.
//
//   npm run calls-spike -- build|test|size [--target <rust target>] [--release]
//   npm run calls-spike -- run [--target ...] -- loopback
//
// The engine is LiveKit's prebuilt libwebrtc, with BoringSSL's symbols renamed as the app links it: scripts/webrtc-engine.ts
// finds or downloads it for the target (PC_WEBRTC_PREBUILT, or a cache of this user's) and points LK_CUSTOM_WEBRTC at it.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { engineEnv, hostTarget } from "./webrtc-engine.ts";

export { hostTarget, WEBRTC_TAG, webrtcTriple } from "./webrtc-engine.ts";

/** The app's Android minSdkVersion (tauri.conf.json): the NDK compilers are named after it. */
const ANDROID_API = 26;

/**
 * The environment for building `target` with the engine: for Android the NDK's clang as linker and C++ compiler
 * (webrtc-sys compiles its bridge with the `cc` crate), as Tauri's CLI sets them for the app. The engine itself comes
 * from `buildEnv`.
 */
export function spikeEnv(env: NodeJS.ProcessEnv, target: string, host = process.platform): NodeJS.ProcessEnv {
  const out = { ...env };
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

/** `spikeEnv` with the renamed engine for `target` (scripts/webrtc-engine.ts). */
export async function buildEnv(env: NodeJS.ProcessEnv, target: string): Promise<NodeJS.ProcessEnv> {
  return engineEnv(spikeEnv(env, target), target);
}

async function main(argv: string[]): Promise<number> {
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
  const env = await buildEnv(process.env, target);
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

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
