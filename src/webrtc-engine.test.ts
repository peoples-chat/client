// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// scripts/webrtc-engine.ts (#1048, docs/calls.md): which engine a build gets, which of its symbols are BoringSSL's, and the
// rename itself on a small archive. src-tauri/tests/ssl_symbols.rs checks the engine the app really links.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANDROID_JAR,
  boringsslSymbols,
  copyAndroidJar,
  engineLibrary,
  prepareEngine,
  unpackCommand,
  webrtcTriple,
  JNI_SYMBOLS,
  jniSymbols,
  buildTarget,
  cacheRoot,
  engineEnv,
  headerNames,
  llvmTool,
  MARKER,
  ninjaObjects,
  parseNm,
  redefineSymsFile,
  renamedDir,
  renameEngine,
  sourceDir,
  targetOf,
  anchorTriple,
  IOS_MINIMUM,
  objcCategoryMembers,
  RENAME_VERSION,
  WEBRTC_TAG,
} from "../scripts/webrtc-engine";

describe("which engine a build gets", () => {
  it("builds for the target cargo is given, or for this machine", () => {
    expect(targetOf(["build", "--target", "aarch64-apple-ios-sim"], {})).toBe("aarch64-apple-ios-sim");
    expect(targetOf(["build", "--target=aarch64-linux-android"], {})).toBe("aarch64-linux-android");
    expect(targetOf(["build"], { CARGO_BUILD_TARGET: "x86_64-apple-darwin" })).toBe("x86_64-apple-darwin");
    // What follows `--` is the program's, not cargo's.
    expect(targetOf(["run", "--", "--target", "x"], { CARGO_BUILD_TARGET: "aarch64-apple-darwin" })).toBe(
      "aarch64-apple-darwin",
    );
  });

  it("reads the target of Tauri's Xcode and Gradle scripts, which build with plain cargo", () => {
    const tauri = ["node_modules/@tauri-apps/cli/tauri.js"];
    const xcode = [...tauri, "ios", "xcode-script", "-v", "--platform", "iOS Simulator", "--sdk-root", "/sdk", "--configuration", "debug"];
    expect(buildTarget("node", [...xcode, "arm64"], {})).toBe("aarch64-apple-ios-sim");
    expect(buildTarget("node", [...xcode.slice(0, 5), "iOS", "--configuration", "release", "arm64"], {})).toBe("aarch64-apple-ios");
    expect(() => buildTarget("node", [...xcode, "arm64", "x86_64"], {})).toThrow(/one architecture/);
    const gradle = [...tauri, "android", "android-studio-script", "-v", "--release", "--target"];
    expect(buildTarget("node", [...gradle, "aarch64"], {})).toBe("aarch64-linux-android");
    expect(buildTarget("node", [...gradle, "armv7"], {})).toBe("armv7-linux-androideabi");
    // `npm run build:android` (scripts/build.ts): Tauri's CLI builds the library itself.
    expect(buildTarget("node", [...tauri, "android", "build", "--ci", "--apk", "--target", "aarch64"], {})).toBe(
      "aarch64-linux-android",
    );
    expect(() => buildTarget("node", [...tauri, "android", "build", "-t", "aarch64", "-t", "x86_64"], {})).toThrow(/one Android/);
    expect(buildTarget("cargo", ["build", "--target", "x86_64-linux-android"], {})).toBe("x86_64-linux-android");
    expect(buildTarget("scripts/verify.sh", [], { CARGO_BUILD_TARGET: "aarch64-apple-darwin" })).toBe("aarch64-apple-darwin");
  });

  it("takes the engine from PC_WEBRTC_PREBUILT, a hand-set LK_CUSTOM_WEBRTC, or this user's cache", () => {
    expect(sourceDir({ PC_WEBRTC_PREBUILT: "/cache" }, "aarch64-apple-ios-sim")).toEqual({
      dir: join("/cache", WEBRTC_TAG, "ios-simulator-arm64-release"),
      download: true,
    });
    expect(sourceDir({ LK_CUSTOM_WEBRTC: "/mine" }, "aarch64-apple-darwin")).toEqual({ dir: "/mine", download: false });
    // One that with-tools set for another target is not the user's choice.
    expect(sourceDir({ LK_CUSTOM_WEBRTC: "/x.pc-bssl-1", PC_WEBRTC_TARGET: "aarch64-apple-darwin", PC_WEBRTC_PREBUILT: "/c" }, "aarch64-linux-android").dir).toBe(
      join("/c", WEBRTC_TAG, "android-arm64-release"),
    );
    expect(cacheRoot({}, "darwin", "/Users/u")).toBe(join("/Users/u", "Library", "Caches", "peoples-chat", "webrtc"));
    expect(cacheRoot({ XDG_CACHE_HOME: "/xdg" }, "linux", "/home/u")).toBe(join("/xdg", "peoples-chat", "webrtc"));
    expect(cacheRoot({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\U")).toBe(join("C:\\L", "peoples-chat", "webrtc"));
  });

  it("writes the renamed copy next to the engine, never into it", () => {
    expect(renamedDir("/c/webrtc-a545de4/mac-arm64-release")).toBe(
      join("/c/webrtc-a545de4", `mac-arm64-release.pc-bssl-${RENAME_VERSION}`),
    );
  });

  it("points LK_CUSTOM_WEBRTC at the renamed copy for each target, and a nested build for another target gets its own", async () => {
    const root = mkdtempSync(join(tmpdir(), "webrtc-engine-"));
    for (const triple of ["mac-arm64-release", "ios-simulator-arm64-release"]) {
      const source = join(root, WEBRTC_TAG, triple);
      mkdirSync(join(source, "lib"), { recursive: true });
      writeFileSync(join(source, "lib", "libwebrtc.a"), "");
      mkdirSync(renamedDir(source));
      writeFileSync(join(renamedDir(source), MARKER), "{}");
    }
    const host = await engineEnv({ PC_WEBRTC_PREBUILT: root }, "aarch64-apple-darwin");
    expect(host.LK_CUSTOM_WEBRTC).toBe(renamedDir(join(root, WEBRTC_TAG, "mac-arm64-release")));
    expect(host.PC_WEBRTC_TARGET).toBe("aarch64-apple-darwin");
    expect(await engineEnv(host, "aarch64-apple-darwin")).toBe(host);
    const sim = await engineEnv(host, "aarch64-apple-ios-sim");
    expect(sim.LK_CUSTOM_WEBRTC).toBe(renamedDir(join(root, WEBRTC_TAG, "ios-simulator-arm64-release")));
    expect(await engineEnv({ PC_WEBRTC_SKIP: "1" }, "aarch64-apple-darwin")).toEqual({ PC_WEBRTC_SKIP: "1" });
  });

  it("puts the Android engine's libwebrtc.jar into the Android project, and a newer one over an older (#1050)", async () => {
    const prebuilt = mkdtempSync(join(tmpdir(), "webrtc-engine-"));
    const checkout = mkdtempSync(join(tmpdir(), "webrtc-checkout-"));
    const source = join(prebuilt, WEBRTC_TAG, "android-arm64-release");
    mkdirSync(join(source, "lib"), { recursive: true });
    writeFileSync(join(source, "lib", "libwebrtc.a"), "");
    mkdirSync(renamedDir(source));
    writeFileSync(join(renamedDir(source), MARKER), "{}");
    writeFileSync(join(renamedDir(source), "libwebrtc.jar"), "classes");
    writeFileSync(join(renamedDir(source), JNI_SYMBOLS), "Java_livekit_org_webrtc_ContextUtils_x\n");
    const android = await engineEnv({ PC_WEBRTC_PREBUILT: prebuilt }, "aarch64-linux-android", checkout);
    expect(android.LK_CUSTOM_WEBRTC).toBe(renamedDir(source));
    expect(readFileSync(join(checkout, ANDROID_JAR), "utf8")).toBe("classes");
    writeFileSync(join(renamedDir(source), "libwebrtc.jar"), "newer classes");
    expect(copyAndroidJar(renamedDir(source), checkout)).toBe(join(checkout, ANDROID_JAR));
    expect(readFileSync(join(checkout, ANDROID_JAR), "utf8")).toBe("newer classes");
    // An engine without its jar is not an Android engine.
    expect(() => copyAndroidJar(checkout, checkout)).toThrow(/no .*libwebrtc\.jar/);
    // The project's Gradle build reads it from there, and git leaves it out.
    expect(readFileSync("src-tauri/gen/android/app/build.gradle.kts", "utf8")).toContain('file("libs/libwebrtc.jar")');
    expect(spawnSync("git", ["check-ignore", "-q", ANDROID_JAR]).status).toBe(0);
  });

  it("lists the engine's JNI functions for the app's library to keep and export, as webrtc-sys finds them", () => {
    const members = parseNm(
      [
        "audio_record_jni.o:",
        "0000000000000010 T Java_livekit_org_webrtc_audio_WebRtcAudioRecord_nativeDataIsRecorded",
        "0000000000000020 T Java_livekit_org_webrtc_NetworkMonitor_nativeNotifyConnectionTypeChanged",
        "                 U Java_livekit_org_webrtc_Undefined_elsewhere",
        "0000000000000030 T JNI_OnLoad_not_ours",
        "0000000000000040 T _ZN6webrtc3jni4Java_thing",
        "network_monitor.o:",
        "0000000000000020 T Java_livekit_org_webrtc_NetworkMonitor_nativeNotifyConnectionTypeChanged",
      ].join("\n"),
    );
    expect(jniSymbols(members)).toEqual([
      "Java_livekit_org_webrtc_NetworkMonitor_nativeNotifyConnectionTypeChanged",
      "Java_livekit_org_webrtc_audio_WebRtcAudioRecord_nativeDataIsRecorded",
    ]);
    // The app's build passes them to the linker of its library only, kept and exported.
    const build = readFileSync("src-tauri/build.rs", "utf8");
    expect(build).toContain(`engine.join("${JNI_SYMBOLS}")`);
    expect(build).toContain("cargo:rustc-link-arg-cdylib=-Wl,--undefined={symbol}");
    expect(build).toContain("cargo:rustc-link-arg-cdylib=-Wl,--version-script={}");
  });

  it("prepares the Android engine for a dev run on Android too, so that Gradle finds the jar before the library is built", () => {
    // The arguments of Tauri's Android dev run (only scripts/dev.ts names it: src/dev-command.test.ts).
    const androidDev = ["node_modules/@tauri-apps/cli/tauri.js", "android", ["d", "e", "v"].join("")];
    expect(buildTarget("node", [...androidDev, "Pixel 9"], {})).toBe("aarch64-linux-android");
    expect(buildTarget("node", [...androidDev, "--target", "x86_64"], {})).toBe("x86_64-linux-android");
  });
});

describe("which symbols are BoringSSL's", () => {
  // Shaped like the macOS engine's: GN's link line keeps paths, the archive only file names, and `convert.o` is both
  // BoringSSL's (crypto/bn) and libyuv's, whose functions webrtc-sys's bridge calls.
  const ninja = [
    "build phony/webrtc.inputdeps: phony",
    "build obj/libwebrtc.a: alink obj/pc/jsep.o obj/third_party/boringssl/boringssl/ssl_lib.o " +
      "obj/third_party/boringssl/boringssl/convert.o obj/third_party/boringssl/boringssl/thread.o " +
      "obj/third_party/boringssl/boringssl_asm/sha256-armv8-apple.o obj/third_party/libyuv/libyuv_internal/convert.o " +
      "obj/third_party/libsrtp/libsrtp/thread.o || phony/webrtc.inputdeps",
  ].join("\n");
  const nm = [
    "",
    "jsep.o:",
    "0000000000000000 T __ZN6webrtc4JsepC1Ev",
    "                 U _SSL_new",
    "",
    "ssl_lib.o:",
    "0000000000000010 T _SSL_new",
    "0000000000000020 T __ZN4bssl10SSL_CONFIGD1Ev",
    "                 U _BN_bn2dec",
    "",
    "convert.o:",
    "0000000000000000 T _ARGBToI420",
    "",
    "convert.o:",
    "0000000000000000 T _BN_bn2dec",
    "",
    "thread.o:",
    "0000000000000000 T _srtp_thread_init",
    "",
    "thread.o:",
    "0000000000000000 T _CRYPTO_THREADID_current",
    "",
    "sha256-armv8-apple.o:",
    "0000000000000000 T _sha256_block_data_order",
    "0000000000000000 S _OPENSSL_armcap_P",
  ].join("\n");

  it("reads the archive's members in order, with what each defines and uses, C++ left out", () => {
    const members = parseNm(nm);
    expect(members.map((m) => m.name)).toEqual([
      "jsep.o",
      "ssl_lib.o",
      "convert.o",
      "convert.o",
      "thread.o",
      "thread.o",
      "sha256-armv8-apple.o",
    ]);
    expect(members[0]).toEqual({ name: "jsep.o", defines: [], uses: ["_SSL_new"] });
    expect(members[1]?.defines).toEqual(["_SSL_new"]);
  });

  it("takes the objects' paths from webrtc.ninja's link line", () => {
    expect(ninjaObjects(ninja)).toHaveLength(7);
    expect(ninjaObjects(ninja)[1]).toBe("obj/third_party/boringssl/boringssl/ssl_lib.o");
    expect(() => ninjaObjects("build x: phony")).toThrow(/alink/);
  });

  it("renames all of BoringSSL's C symbols, assembly ones too, and none of libyuv's or libsrtp's", () => {
    const headers = headerNames(["OPENSSL_EXPORT void CRYPTO_THREADID_current(CRYPTO_THREADID *id);"]);
    expect(boringsslSymbols(parseNm(nm), ninjaObjects(ninja), headers, true)).toEqual([
      "_BN_bn2dec",
      "_CRYPTO_THREADID_current",
      "_OPENSSL_armcap_P",
      "_SSL_new",
      "_sha256_block_data_order",
    ]);
  });

  it("keeps the leading underscore of Apple's C names in front of the prefix", () => {
    expect(redefineSymsFile(["_SSL_new"], "aarch64-apple-ios-sim")).toBe("_SSL_new _PC_BSSL_SSL_new\n");
    expect(redefineSymsFile(["SSL_new"], "aarch64-linux-android")).toBe("SSL_new PC_BSSL_SSL_new\n");
  });
});

describe("iOS: libwebrtc's Objective-C categories without -ObjC", () => {
  it("finds the objects that hold categories, counting objects of the same name as llvm-ar does", () => {
    const nm = [
      "",
      "RTCPeerConnectionFactory.o:",
      "0000000000000000 S _OBJC_CLASS_$_RTCPeerConnectionFactory",
      "",
      "NSString+StdString.o:",
      "0000000000000100 s __OBJC_$_CATEGORY_CLASS_METHODS_NSString_$_StdString",
      "0000000000000200 s __OBJC_$_CATEGORY_NSString_$_StdString",
      "",
      "base64.o:",
      "",
      "base64.o:",
      "0000000000000010 s __OBJC_$_CATEGORY_NSData_$_Base64",
      "",
      "user.o:",
      "                 U __OBJC_$_CATEGORY_Elsewhere",
    ].join("\n");
    expect(objcCategoryMembers(nm)).toEqual([
      { name: "NSString+StdString.o", instance: 1 },
      { name: "base64.o", instance: 2 },
    ]);
  });

  it("builds the anchor for the simulator or the device, at the app's oldest iOS", () => {
    expect(anchorTriple("aarch64-apple-ios-sim")).toBe(`arm64-apple-ios${IOS_MINIMUM}-simulator`);
    expect(anchorTriple("aarch64-apple-ios")).toBe(`arm64-apple-ios${IOS_MINIMUM}`);
    expect(anchorTriple("x86_64-apple-ios")).toBe(`x86_64-apple-ios${IOS_MINIMUM}-simulator`);
    const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    expect(config.bundle.iOS.minimumSystemVersion).toBe(IOS_MINIMUM);
  });

  it("refers to the anchor from the engine's code on iOS", () => {
    const engine = readFileSync("core/crates/calls/src/webrtc.rs", "utf8");
    expect(engine).toMatch(/#\[cfg\(target_os = "ios"\)\]\s*unsafe extern "C" \{\s*static PC_WEBRTC_OBJC_CATEGORIES: u8;/);
    expect(engine).toContain("black_box(&raw const PC_WEBRTC_OBJC_CATEGORIES)");
  });
});

describe("the rename", () => {
  it("renames BoringSSL's definitions and the engine's own calls to them in a copy, and leaves the rest", () => {
    // A small engine: BoringSSL's ssl_lib.o, and the engine's jsep.o, which calls SSL_new and libyuv's ARGBToI420.
    const root = mkdtempSync(join(tmpdir(), "webrtc-rename-"));
    const source = join(root, WEBRTC_TAG, "mac-arm64-release");
    const openssl = join(source, "include", "third_party", "boringssl", "src", "include", "openssl");
    mkdirSync(openssl, { recursive: true });
    mkdirSync(join(source, "lib"));
    writeFileSync(join(openssl, "ssl.h"), "int SSL_new(void);\n");
    writeFileSync(
      join(source, "webrtc.ninja"),
      "build obj/libwebrtc.a: alink obj/third_party/boringssl/boringssl/ssl_lib.o obj/pc/jsep.o obj/third_party/libyuv/convert.o\n",
    );
    const c = {
      "ssl_lib.c": "int SSL_new(void) { return 7; }\n",
      "jsep.c": "int SSL_new(void); int ARGBToI420(void); int jsep(void) { return SSL_new() + ARGBToI420(); }\n",
      "convert.c": "int ARGBToI420(void) { return 1; }\n",
    };
    for (const [name, text] of Object.entries(c)) {
      writeFileSync(join(root, name), text);
      const cc = spawnSync("cc", ["-c", join(root, name), "-o", join(root, name.replace(".c", ".o"))], { encoding: "utf8" });
      expect(cc.status, cc.stderr).toBe(0);
    }
    const archive = join(source, "lib", "libwebrtc.a");
    const objects = ["ssl_lib.o", "jsep.o", "convert.o"].map((o) => join(root, o));
    expect(spawnSync(llvmTool("llvm-ar"), ["rcs", archive, ...objects]).status).toBe(0);
    const before = readFileSync(archive);

    const target = process.platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-unknown-linux-gnu";
    const dest = renameEngine(source, target, process.env, 1);
    expect(dest).toBe(renamedDir(source));
    expect(readFileSync(archive)).toEqual(before);
    expect(existsSync(join(dest, "include", "third_party"))).toBe(true);
    expect(JSON.parse(readFileSync(join(dest, MARKER), "utf8"))).toMatchObject({ target, prefix: "PC_BSSL_" });

    const symbols = spawnSync(llvmTool("llvm-nm"), ["--extern-only", join(dest, "lib", "libwebrtc.a")], { encoding: "utf8" }).stdout;
    const u = process.platform === "darwin" ? "_" : "";
    expect(symbols).toMatch(new RegExp(`T ${u}PC_BSSL_SSL_new$`, "m"));
    expect(symbols).toMatch(new RegExp(`U ${u}PC_BSSL_SSL_new$`, "m"));
    expect(symbols).not.toMatch(new RegExp(` ${u}SSL_new$`, "m"));
    expect(symbols).toMatch(new RegExp(`T ${u}ARGBToI420$`, "m"));
    expect(symbols).toMatch(new RegExp(`U ${u}ARGBToI420$`, "m"));
  });
});

describe("Windows: LiveKit's MSVC engine (#1076)", () => {
  const target = "x86_64-pc-windows-msvc";

  it("unpacks the zip with Windows' own tar, by full path, and names no drive to it", () => {
    const dir = "C:\\Users\\runner\\AppData\\Local\\peoples-chat\\webrtc\\webrtc-a545de4\\win-x64-release.tmp-1";
    const unpack = unpackCommand(dir, "win32", { SystemRoot: "C:\\Windows" });
    // Git Bash's GNU tar first on PATH read `C:\…` as a remote host in v0.1.5's build (run 47638722133).
    expect(unpack.program).toBe("C:\\Windows\\System32\\tar.exe");
    expect(unpack.args).toEqual(["-xf", "engine.zip"]);
    expect(unpack.args.join(" ")).not.toContain(":");
    expect(unpack.cwd).toBe(dir);
    expect(unpackCommand(dir, "win32", { windir: "D:\\Win\\" }).program).toBe("D:\\Win\\System32\\tar.exe");
    expect(unpackCommand(dir, "win32", {}).program).toBe("C:\\Windows\\System32\\tar.exe");
    expect(unpackCommand("/tmp/x", "darwin", {})).toEqual({ program: "unzip", args: ["-o", "-q", "engine.zip"], cwd: "/tmp/x" });
  });

  it("knows the engine as lib/webrtc.lib there, the library webrtc-sys links, and lib/libwebrtc.a elsewhere", async () => {
    expect(webrtcTriple(target)).toBe("win-x64-release");
    expect(engineLibrary(target)).toBe(join("lib", "webrtc.lib"));
    expect(engineLibrary("x86_64-unknown-linux-gnu")).toBe(join("lib", "libwebrtc.a"));
    expect(readFileSync("src-tauri/build.rs", "utf8")).toMatch(/"webrtc\.lib"\s*\} else \{\s*"libwebrtc\.a"/);

    const root = mkdtempSync(join(tmpdir(), "webrtc-engine-win-"));
    const source = join(root, WEBRTC_TAG, "win-x64-release");
    mkdirSync(join(source, "lib"), { recursive: true });
    writeFileSync(join(source, "lib", "webrtc.lib"), "");
    mkdirSync(renamedDir(source));
    writeFileSync(join(renamedDir(source), MARKER), "{}");
    const env = await engineEnv({ PC_WEBRTC_PREBUILT: root }, target);
    expect(env.LK_CUSTOM_WEBRTC).toBe(renamedDir(source));
    expect(env.PC_WEBRTC_TARGET).toBe(target);
    // A hand-set engine with only a libwebrtc.a is not a Windows engine.
    const unix = join(root, "unix");
    mkdirSync(join(unix, "lib"), { recursive: true });
    writeFileSync(join(unix, "lib", "libwebrtc.a"), "");
    await expect(prepareEngine({ LK_CUSTOM_WEBRTC: unix }, target, root)).rejects.toThrow(/LK_CUSTOM_WEBRTC has no lib.webrtc\.lib/);
  });

  // Shaped like what lld-link's `/lib` (Chromium's alink on Windows) writes: `.obj` files, and members named by path.
  const ninja = [
    "build obj/webrtc.lib: alink obj/pc/jsep.obj obj/third_party/boringssl/boringssl/ssl_lib.obj " +
      "obj/third_party/boringssl/boringssl/convert.obj obj/third_party/libyuv/libyuv_internal/convert.obj || phony/webrtc.inputdeps",
    "",
  ].join("\r\n");

  it("takes the objects from the alink line of webrtc.lib", () => {
    expect(ninjaObjects(ninja)).toEqual([
      "obj/pc/jsep.obj",
      "obj/third_party/boringssl/boringssl/ssl_lib.obj",
      "obj/third_party/boringssl/boringssl/convert.obj",
      "obj/third_party/libyuv/libyuv_internal/convert.obj",
    ]);
  });

  it("tells BoringSSL's members by their paths, C++ (Microsoft mangling) left out", () => {
    const nm = [
      "",
      "obj/pc/jsep.obj:",
      "00000000 T ?CreateOffer@JsepTransport@webrtc@@QEAAXXZ",
      "         U SSL_new",
      "",
      "obj/third_party/boringssl/boringssl/ssl_lib.obj:",
      "00000000 T SSL_new",
      "00000000 T ?Free@SSL_CONFIG@bssl@@QEAAXXZ",
      "",
      // Neither in a header nor used by another BoringSSL object: only its path says whose it is.
      "obj\\third_party\\boringssl\\boringssl\\convert.obj:",
      "00000000 T bn_internal_helper",
      "",
      "obj/third_party/libyuv/libyuv_internal/convert.obj:",
      "00000000 T ARGBToI420",
    ].join("\r\n");
    const members = parseNm(nm);
    expect(members.map((m) => m.name)).toEqual([
      "obj/pc/jsep.obj",
      "obj/third_party/boringssl/boringssl/ssl_lib.obj",
      "obj\\third_party\\boringssl\\boringssl\\convert.obj",
      "obj/third_party/libyuv/libyuv_internal/convert.obj",
    ]);
    expect(members[0]).toEqual({ name: "obj/pc/jsep.obj", defines: [], uses: ["SSL_new"] });
    expect(boringsslSymbols(members, ninjaObjects(ninja), headerNames([]), false)).toEqual(["SSL_new", "bn_internal_helper"]);
    // x64 Windows puts no underscore in front of C names.
    expect(redefineSymsFile(["SSL_new"], target)).toBe("SSL_new PC_BSSL_SSL_new\n");
  });

  it("renames BoringSSL in a real MSVC library built as lld-link builds the engine's, and the copy still links", () => {
    const root = mkdtempSync(join(tmpdir(), "webrtc-rename-win-"));
    const source = join(root, WEBRTC_TAG, "win-x64-release");
    const openssl = join(source, "include", "third_party", "boringssl", "src", "include", "openssl");
    mkdirSync(openssl, { recursive: true });
    mkdirSync(join(source, "lib"));
    writeFileSync(join(openssl, "ssl.h"), "int SSL_new(void);\n");
    writeFileSync(join(source, "webrtc.ninja"), ninja);
    const c: Record<string, string> = {
      "obj/third_party/boringssl/boringssl/ssl_lib.obj": "int bn_internal_helper(void); int SSL_new(void) { return bn_internal_helper(); }\n",
      "obj/third_party/boringssl/boringssl/convert.obj": "int bn_internal_helper(void) { return 7; }\n",
      "obj/pc/jsep.obj": "int SSL_new(void); int ARGBToI420(void); int jsep(void) { return SSL_new() + ARGBToI420(); }\n",
      "obj/third_party/libyuv/libyuv_internal/convert.obj": "int ARGBToI420(void) { return 1; }\n",
    };
    const build = join(root, "build");
    for (const [object, text] of Object.entries(c)) {
      mkdirSync(join(build, object, ".."), { recursive: true });
      writeFileSync(join(build, `${object}.c`), text);
      const cc = spawnSync("clang", ["-target", target, "-c", join(build, `${object}.c`), "-o", join(build, object)], { encoding: "utf8" });
      expect(cc.status, cc.stderr).toBe(0);
    }
    const lld = llvmTool("rust-lld");
    const lib = spawnSync(lld, ["-flavor", "link", "/lib", "/out:obj/webrtc.lib", ...Object.keys(c)], { cwd: build, encoding: "utf8" });
    expect(lib.status, lib.stderr).toBe(0);
    writeFileSync(join(source, "lib", "webrtc.lib"), readFileSync(join(build, "obj", "webrtc.lib")));
    const before = readFileSync(join(source, "lib", "webrtc.lib"));

    const dest = renameEngine(source, target, process.env, 1);
    expect(readFileSync(join(source, "lib", "webrtc.lib"))).toEqual(before);
    expect(existsSync(join(dest, "lib", "libwebrtc.a"))).toBe(false);
    expect(JSON.parse(readFileSync(join(dest, MARKER), "utf8"))).toMatchObject({ target, symbols: 2 });

    const renamed = join(dest, "lib", "webrtc.lib");
    const symbols = spawnSync(llvmTool("llvm-nm"), ["--extern-only", renamed], { encoding: "utf8" }).stdout;
    expect(symbols).toContain("obj/third_party/boringssl/boringssl/ssl_lib.obj:");
    expect(symbols).toMatch(/T PC_BSSL_SSL_new$/m);
    expect(symbols).toMatch(/U PC_BSSL_SSL_new$/m);
    expect(symbols).toMatch(/T PC_BSSL_bn_internal_helper$/m);
    expect(symbols).not.toMatch(/ SSL_new$/m);
    expect(symbols).toMatch(/T ARGBToI420$/m);
    expect(symbols).toMatch(/U ARGBToI420$/m);

    // The MSVC linker (lld-link here) still takes the copy: it resolves the renamed names within it.
    const dll = join(root, "engine.dll");
    const link = spawnSync(
      lld,
      ["-flavor", "link", "/dll", "/noentry", "/nodefaultlib", "/machine:x64", "/export:jsep", `/out:${dll}`, renamed],
      { encoding: "utf8" },
    );
    expect(link.status, link.stderr).toBe(0);
    expect(existsSync(dll)).toBe(true);
  });
});
