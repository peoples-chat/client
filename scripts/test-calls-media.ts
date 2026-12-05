// SPDX-License-Identifier: AGPL-3.0-only
// Runs the app's call tests on Google's libwebrtc: the back end built with the feature `calls-media` (docs/calls.md),
// its two-client call (src-tauri/tests/call_media_webrtc.rs) and the rest of the call tests on the real engine's build.
//
//   npm run test:calls-media [-- <nextest filters and flags>]
//   npm run test:calls-media -- clippy
//
// The engine is found as the spike finds it (scripts/calls-spike.ts): LK_CUSTOM_WEBRTC, or PC_WEBRTC_PREBUILT's unpacked
// folder for this machine, or else webrtc-sys downloads it during the build.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { hostTarget, spikeEnv } from "./calls-spike.ts";

/** The cargo command line: the call tests of the back end with the engine, or `clippy` over that build. */
export function testArgs(rest: string[]): string[] {
  const manifest = join(import.meta.dirname, "..", "src-tauri", "Cargo.toml");
  if (rest[0] === "clippy") {
    return ["clippy", "--manifest-path", manifest, "--features", "calls-media", "--tests", "--", "-D", "warnings"];
  }
  const filters = rest.length > 0 ? rest : ["--test", "call_media_webrtc", "--test", "call_media", "--test", "calls"];
  return ["nextest", "run", "--manifest-path", manifest, "--features", "calls-media", ...filters];
}

if (import.meta.main) {
  const env = spikeEnv(process.env, hostTarget());
  const status = spawnSync("cargo", testArgs(process.argv.slice(2)), { env, stdio: "inherit" }).status ?? 1;
  process.exit(status);
}
