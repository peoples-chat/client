// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/calls-spike.ts (#992, docs/calls.md): which prebuilt libwebrtc a target builds against, and the Android NDK
// environment. The spike's own tests run against the engine: `npm run calls-spike -- test`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildEnv, spikeEnv, WEBRTC_TAG, webrtcTriple } from "../scripts/calls-spike";
import { testArgs } from "../scripts/test-calls-media";

describe("scripts/calls-spike.ts", () => {
  it("names webrtc-sys-build's folder for every target the app ships", () => {
    expect(webrtcTriple("aarch64-apple-darwin")).toBe("mac-arm64-release");
    expect(webrtcTriple("x86_64-apple-darwin")).toBe("mac-x64-release");
    expect(webrtcTriple("aarch64-apple-ios")).toBe("ios-device-arm64-release");
    expect(webrtcTriple("aarch64-apple-ios-sim")).toBe("ios-simulator-arm64-release");
    expect(webrtcTriple("aarch64-linux-android")).toBe("android-arm64-release");
    expect(webrtcTriple("x86_64-linux-android")).toBe("android-x64-release");
    expect(webrtcTriple("x86_64-pc-windows-msvc")).toBe("win-x64-release");
    expect(webrtcTriple("x86_64-unknown-linux-gnu")).toBe("linux-x64-release");
    expect(() => webrtcTriple("armv7-linux-androideabi")).toThrow(/no prebuilt/);
  });

  it("builds the spike on the engine the app links, renamed for its target (scripts/webrtc-engine.ts)", async () => {
    const prepared = { LK_CUSTOM_WEBRTC: "/c/sim.pc-bssl-1", PC_WEBRTC_TARGET: "aarch64-apple-ios-sim" };
    expect((await buildEnv(prepared, "aarch64-apple-ios-sim")).LK_CUSTOM_WEBRTC).toBe("/c/sim.pc-bssl-1");
    expect(spikeEnv({}, "aarch64-apple-ios-sim").LK_CUSTOM_WEBRTC).toBeUndefined();
  });

  it("builds for Android with the NDK's clang at the app's minimum API level", () => {
    const env = spikeEnv({ NDK_HOME: "/ndk" }, "aarch64-linux-android", "darwin");
    const bin = join("/ndk", "toolchains", "llvm", "prebuilt", "darwin-x86_64", "bin");
    expect(env.CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER).toBe(join(bin, "aarch64-linux-android26-clang"));
    expect(env.CXX_aarch64_linux_android).toBe(join(bin, "aarch64-linux-android26-clang++"));
    expect(env.ANDROID_NDK_HOME).toBe("/ndk");
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(config.bundle.android.minSdkVersion).toBe(26);
    expect(spikeEnv({ NDK_HOME: "/ndk" }, "aarch64-apple-darwin").CXX_aarch64_linux_android).toBeUndefined();
  });

  it("pins the engine webrtc-sys downloads", () => {
    const lock = readFileSync("calls-spike/Cargo.lock", "utf8");
    expect(lock).toMatch(/name = "webrtc-sys"\nversion = "0\.3\.55"/);
    expect(lock).toMatch(/name = "libwebrtc"\nversion = "0\.4\.2"/);
    expect(WEBRTC_TAG).toBe("webrtc-a545de4");
  });
});

describe("scripts/test-calls-media.ts", () => {
  it("runs the call tests with the engine's feature, and the app links the engine the spike measured", () => {
    const args = testArgs([]);
    expect(args.slice(0, 2)).toEqual(["nextest", "run"]);
    expect(args).toContain("calls-media");
    expect(args.join(" ")).toContain("--test call_media_webrtc");
    expect(args.join(" ")).toContain("--test ssl_symbols");
    expect(testArgs(["--test", "calls"]).slice(-2)).toEqual(["--test", "calls"]);
    expect(testArgs(["clippy"])).toEqual(expect.arrayContaining(["clippy", "calls-media", "-D", "warnings"]));
    const lock = readFileSync("src-tauri/Cargo.lock", "utf8");
    expect(lock).toMatch(/name = "webrtc-sys"\nversion = "0\.3\.55"/);
    expect(lock).toMatch(/name = "libwebrtc"\nversion = "0\.4\.2"/);
    const manifest = readFileSync("src-tauri/Cargo.toml", "utf8");
    // On in every build (#1048). The same feature has the core's tests linked for the engine (pc-domain's build.rs).
    expect(manifest).toMatch(/^calls-media = \["pc-calls\/calls-media", "pc-domain\/calls-media"\]$/m);
    expect(readFileSync("core/crates/domain/Cargo.toml", "utf8")).toMatch(/^calls-media = \["pc-calls\/calls-media"\]$/m);
    expect(readFileSync("core/crates/calls/Cargo.toml", "utf8")).toMatch(/^calls-media = \["dep:libwebrtc"/m);
    expect(manifest).toMatch(/^default = \[.*"calls-media".*\]$/m);
  });
});
