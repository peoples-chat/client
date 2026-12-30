// SPDX-License-Identifier: AGPL-3.0-only
// Runs the call tests on Google's libwebrtc (docs/calls.md): the two-client call
// (core/crates/domain/tests/call_media_webrtc.rs), the symbol check of the app's link (src-tauri/tests/ssl_symbols.rs)
// and the rest of the core's call tests (call_media.rs, calls.rs). The feature `calls-media` is on by
// default, so `npm run verify` runs them too; this runs only them.
//
//   npm run test:calls-media [-- <nextest filters and flags>]
//   npm run test:calls-media -- clippy
//
// The engine is the renamed copy scripts/webrtc-engine.ts prepares (PC_WEBRTC_PREBUILT, or a download).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { buildEnv, hostTarget } from "./calls-spike.ts";

/** The cargo command line: the call tests of the back end with the engine, or `clippy` over that build. */
export function testArgs(rest: string[]): string[] {
  const manifest = join(import.meta.dirname, "..", "src-tauri", "Cargo.toml");
  if (rest[0] === "clippy") {
    return ["clippy", "--manifest-path", manifest, "--features", "calls-media", "--tests", "--", "-D", "warnings"];
  }
  const filters =
    rest.length > 0
      ? rest
      : ["--test", "call_media_webrtc", "--test", "ssl_symbols", "--test", "call_media", "--test", "calls"];
  return ["nextest", "run", "--manifest-path", manifest, "--features", "calls-media", ...filters];
}

if (import.meta.main) {
  const env = await buildEnv(process.env, hostTarget());
  const status = spawnSync("cargo", testArgs(process.argv.slice(2)), { env, stdio: "inherit" }).status ?? 1;
  process.exit(status);
}
