// SPDX-License-Identifier: AGPL-3.0-only
// The call media engine for a build (docs/calls.md, "How the build separates BoringSSL from OpenSSL"): LiveKit's prebuilt
// libwebrtc for the target, with the symbols of the BoringSSL inside it renamed, so that it links next to the OpenSSL that
// MDK's SQLCipher brings. scripts/with-tools.ts calls `engineEnv` for every build and points LK_CUSTOM_WEBRTC, which
// webrtc-sys's build script reads, at the renamed copy; src-tauri/build.rs refuses an engine that was not renamed.
//
//   node scripts/webrtc-engine.ts [<rust target>]    prepares the engine for the target and prints its folder
//                                                    (Android: also copies its libwebrtc.jar into the Android project)
//
// Where the engine comes from: LK_CUSTOM_WEBRTC set by hand, or else `<root>/webrtc-a545de4/<triple>/` with <root> the
// folder PC_WEBRTC_PREBUILT names or else a cache of this user's (downloaded once, as webrtc-sys itself would download it).
// The renamed copy is written next to it, as `<triple>.pc-bssl-<version>/`; the engine itself is never changed.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/** The tag webrtc-sys 0.3.55 downloads (webrtc-sys-build's WEBRTC_TAG). */
export const WEBRTC_TAG = "webrtc-a545de4";

/** What every renamed BoringSSL symbol starts with. */
export const PREFIX = "PC_BSSL_";

/**
 * The recipe's version: part of the renamed copy's folder name, so that a change to how symbols are chosen or renamed
 * makes a new copy instead of using an old one.
 */
export const RENAME_VERSION = 2;

/** The file in a renamed copy that says it is one, and which engine and target it was made from. src-tauri/build.rs reads it. */
export const MARKER = "pc-bssl-renamed.json";

/**
 * iOS: the symbol of the one object that holds libwebrtc's Objective-C categories in the copy (`objcCategoryMembers`).
 * core/crates/calls/src/webrtc.rs refers to it, so the linker loads them without `-ObjC`.
 */
export const CATEGORIES_ANCHOR = "PC_WEBRTC_OBJC_CATEGORIES";

/** The app's oldest iOS (tauri.conf.json's `bundle.iOS.minimumSystemVersion`), for the anchor's object. */
export const IOS_MINIMUM = "18.0";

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

export function hostTarget(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  return `${arch}-unknown-linux-gnu`;
}

/** The Rust target a command builds for: its `--target`, or CARGO_BUILD_TARGET, or this machine. */
export function targetOf(args: string[], env: NodeJS.ProcessEnv): string {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--") break;
    if (arg === "--target" && args[i + 1]) return args[i + 1] as string;
    if (arg.startsWith("--target=")) return arg.slice("--target=".length);
  }
  return env.CARGO_BUILD_TARGET || hostTarget();
}

/**
 * The Rust target a command with-tools runs builds for. cargo: its own (`targetOf`). Tauri builds the Rust library
 * with plain cargo, not the runner, in the script Xcode calls and in its Android commands, so their arguments say it:
 * `tauri ios xcode-script --platform "iOS Simulator" … arm64` (the architectures last), and
 * `tauri android build|dev|android-studio-script --target aarch64`. Anything else: CARGO_BUILD_TARGET or this machine.
 */
export function buildTarget(command: string, args: string[], env: NodeJS.ProcessEnv): string {
  if (command === "cargo") return targetOf(args, env);
  if (args.includes("xcode-script")) {
    const platform = args[args.indexOf("--platform") + 1] ?? "";
    const simulator = /simulator/i.test(platform);
    const targets = new Set(
      args
        .filter((arg) => arg === "arm64" || arg === "x86_64")
        .map((arch) => (arch === "x86_64" ? "x86_64-apple-ios" : simulator ? "aarch64-apple-ios-sim" : "aarch64-apple-ios")),
    );
    if (targets.size > 1) throw new Error(`webrtc-engine: one architecture per Xcode build, not ${[...targets].join(", ")}`);
    const [target] = targets;
    if (target) return target;
  }
  if (args.includes("android")) {
    const android: Record<string, string> = {
      aarch64: "aarch64-linux-android",
      armv7: "armv7-linux-androideabi",
      i686: "i686-linux-android",
      x86_64: "x86_64-linux-android",
    };
    const targets = new Set(
      args.flatMap((arg, i) => {
        const value = args[i + 1];
        return (arg === "--target" || arg === "-t") && value && android[value] ? [android[value]] : [];
      }),
    );
    if (targets.size > 1) throw new Error(`webrtc-engine: one Android target per build, not ${[...targets].join(", ")}`);
    const [target] = targets;
    if (target) return target;
    // A dev run on Android without `--target`, for the device's own architecture: Gradle's first task needs libwebrtc.jar (ANDROID_JAR),
    // which is the same in every Android engine, before the library is built. That build prepares its own engine.
    return "aarch64-linux-android";
  }
  return targetOf([], env);
}

/** Where downloaded engines are kept when PC_WEBRTC_PREBUILT is not set: one cache for all checkouts of this user. */
export function cacheRoot(env: NodeJS.ProcessEnv, platform = process.platform, home = homedir()): string {
  if (platform === "darwin") return join(home, "Library", "Caches", "peoples-chat", "webrtc");
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "peoples-chat", "webrtc");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "peoples-chat", "webrtc");
}

/** The unchanged engine for `target`, and whether it may be downloaded there. */
export function sourceDir(env: NodeJS.ProcessEnv, target: string): { dir: string; download: boolean } {
  if (env.LK_CUSTOM_WEBRTC && env.PC_WEBRTC_TARGET === undefined) return { dir: env.LK_CUSTOM_WEBRTC, download: false };
  const root = env.PC_WEBRTC_PREBUILT || cacheRoot(env);
  return { dir: join(root, WEBRTC_TAG, webrtcTriple(target)), download: true };
}

/** The renamed copy of the engine in `source`: next to it, never in it. */
export function renamedDir(source: string): string {
  return join(dirname(source), `${basename(source)}.pc-bssl-${RENAME_VERSION}`);
}

/**
 * The engine's archive in its folder: `lib/libwebrtc.a`, or on Windows `lib/webrtc.lib`, an MSVC (COFF) library, the one
 * webrtc-sys links there (`rustc-link-lib=static=webrtc`). src-tauri/build.rs names the same file.
 */
export function engineLibrary(target: string): string {
  return join("lib", target.includes("windows") ? "webrtc.lib" : "libwebrtc.a");
}

/** The prebuilt engine's archive name in LiveKit's releases (webrtc-sys-build's `download_url`). */
export function downloadUrl(target: string): string {
  return `https://github.com/livekit/rust-sdks/releases/download/${WEBRTC_TAG}/webrtc-${webrtcTriple(target)}.zip`;
}

/** One object in the archive, in archive order: its file name and the external C symbols it defines and uses. */
export type Member = { name: string; defines: string[]; uses: string[] };

/** A C++ symbol (Itanium or Microsoft mangling): never one of OpenSSL's names, so never renamed. */
export function isCxx(symbol: string): boolean {
  return /^_{1,2}Z/.test(symbol) || symbol.startsWith("?");
}

/**
 * The members of an archive from `llvm-nm --extern-only <archive>`: a `<member>:` line before each member's symbols, then `<address> <type> <name>`, or `U <name>` for one it uses. C++ symbols are left out.
 */
export function parseNm(output: string): Member[] {
  const members: Member[] = [];
  for (const line of output.split(/\r?\n/)) {
    // `member.o:` for one archive, `archive.a(member.o):` for several.
    const header = /^(?:\S*\(([^()]+)\)|(\S+)):$/.exec(line);
    if (header) {
      members.push({ name: (header[1] ?? header[2]) as string, defines: [], uses: [] });
      continue;
    }
    const fields = line.trim().split(/\s+/);
    const member = members[members.length - 1];
    if (!member || fields.length < 2) continue;
    const [type, symbol] = fields.slice(-2) as [string, string];
    if (isCxx(symbol)) continue;
    if (type === "U") member.uses.push(symbol);
    else if (type !== "w" && type !== "v") member.defines.push(symbol);
  }
  return members;
}

/**
 * The objects GN put into the engine's archive, with their paths (`obj/third_party/boringssl/boringssl/ssl_lib.o`, on
 * Windows `….obj`): the inputs of the `alink` line in the engine's webrtc.ninja for `libwebrtc.a` or, on Windows,
 * `webrtc.lib`. llvm-ar's archives keep only file names; lld-link's (`/lib`, Windows) may keep paths relative to the archive.
 */
export function ninjaObjects(ninja: string): string[] {
  const link = ninja.split(/\r?\n/).find((line) => /^build \S*(?:libwebrtc\.a|webrtc\.lib): alink /.test(line));
  if (!link) throw new Error("webrtc-engine: webrtc.ninja has no alink line for libwebrtc.a or webrtc.lib");
  return link.split(/\s+/).filter((word) => word.endsWith(".o") || word.endsWith(".obj"));
}

/** The names BoringSSL's public headers declare (any identifier in `include/openssl/*.h`). */
export function headerNames(headers: string[]): Set<string> {
  const names = new Set<string>();
  for (const text of headers) for (const word of text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) names.add(word);
  return names;
}

/**
 * The C symbols of BoringSSL in the archive: every external C symbol its objects define. A member whose name is a path
 * (as lld-link may write the Windows engine's: `third_party/boringssl/boringssl/ssl_lib.obj`) is BoringSSL's when that
 * path is under `third_party/boringssl/`. A member named by its file only is BoringSSL's when webrtc.ninja names that
 * file only under `third_party/boringssl/`; for a file name another library uses too (libyuv's `convert.o`, ffmpeg's
 * `mem.o`), when it defines a name of BoringSSL's headers or defines or uses a symbol of the objects that are surely
 * BoringSSL's. Sorted. `underscore`: the target's C names start with `_` (Apple).
 */
export function boringsslSymbols(members: Member[], objects: string[], headers: Set<string>, underscore: boolean): string[] {
  const slashed = (path: string) => path.replaceAll("\\", "/");
  const file = (path: string) => slashed(path).split("/").pop() as string;
  const isBoringssl = (path: string) => `/${slashed(path)}`.includes("/third_party/boringssl/");
  const hasPath = (m: Member) => slashed(m.name).includes("/");
  const ours = new Set(objects.filter(isBoringssl).map(file));
  const theirs = new Set(objects.filter((path) => !isBoringssl(path)).map(file));
  const sure = members.filter((m) => (hasPath(m) ? isBoringssl(m.name) : ours.has(m.name) && !theirs.has(m.name)));
  const sureDefined = new Set(sure.flatMap((m) => m.defines));
  const sureUsed = new Set(sure.flatMap((m) => m.uses));
  const cName = (symbol: string) => (underscore && symbol.startsWith("_") ? symbol.slice(1) : symbol);
  const shared = members.filter(
    (m) =>
      !hasPath(m) &&
      ours.has(m.name) &&
      theirs.has(m.name) &&
      (m.defines.some((s) => headers.has(cName(s)) || sureUsed.has(s)) || m.uses.some((s) => sureDefined.has(s))),
  );
  return [...new Set([...sure, ...shared].flatMap((m) => m.defines))].sort();
}

/**
 * The members that hold Objective-C categories, from `llvm-nm <archive>` (local symbols too): their file name and which
 * of the members of that name it is (1 for the first), as `llvm-ar`'s `N` modifier counts. A category adds methods to a
 * class of another object and defines no symbol anything refers to, so a linker loads its object only with `-ObjC`, and
 * without it libwebrtc stops at `+[NSString stringForStdString:]: unrecognized selector`.
 */
export function objcCategoryMembers(nmOutput: string): { name: string; instance: number }[] {
  const seen = new Map<string, number>();
  const found: { name: string; instance: number }[] = [];
  let current: { name: string; instance: number } | undefined;
  for (const line of nmOutput.split(/\r?\n/)) {
    const header = /^(?:\S*\(([^()]+)\)|(\S+)):$/.exec(line);
    if (header) {
      const name = (header[1] ?? header[2]) as string;
      const instance = (seen.get(name) ?? 0) + 1;
      seen.set(name, instance);
      current = { name, instance };
      continue;
    }
    if (current && /\s_*OBJC_\$_CATEGORY_/.test(line) && !/ U /.test(line) && found.at(-1) !== current) {
      found.push(current);
    }
  }
  return found;
}

/** clang's `-target` for the anchor's object. */
export function anchorTriple(target: string): string {
  const arch = target.startsWith("aarch64") ? "arm64" : "x86_64";
  const simulator = target.endsWith("-sim") || target.startsWith("x86_64");
  return `${arch}-apple-ios${IOS_MINIMUM}${simulator ? "-simulator" : ""}`;
}

/**
 * iOS only: moves libwebrtc's category objects out of `archive` into one object, joined (`ld -r`) with a small one that
 * defines `CATEGORIES_ANCHOR`. On iOS the app's last link is Xcode's, of the Rust library, where `-ObjC` would also load
 * every Tauri plugin's own copy of Tauri's Swift code and fail on 246 duplicate symbols; so the app refers to the
 * anchor instead, and the linker loads the categories with it. On macOS the app's `-ObjC` (build.rs) does it.
 */
function anchorCategories(archive: string, target: string, work: string, env: NodeJS.ProcessEnv): number {
  const ar = llvmTool("llvm-ar", env);
  const members = objcCategoryMembers(run(llvmTool("llvm-nm", env), [archive]));
  if (members.length === 0) throw new Error(`webrtc-engine: no Objective-C categories in ${archive}`);
  const objects: string[] = [];
  members.forEach(({ name, instance }, i) => {
    const dir = join(work, `category-${i}`);
    mkdirSync(dir, { recursive: true });
    const extracted = spawnSync(ar, ["xN", String(instance), archive, name], { cwd: dir, encoding: "utf8" });
    if (extracted.status !== 0) throw new Error(`webrtc-engine: llvm-ar x ${name}: ${extracted.stderr}`);
    objects.push(join(dir, name));
  });
  // Last instances first, so that the counts of the ones still to go stay right.
  for (const { name, instance } of [...members].reverse()) run(ar, ["dN", String(instance), archive, name]);
  const anchorC = join(work, "anchor.c");
  writeFileSync(anchorC, `const char ${CATEGORIES_ANCHOR} = 1;\n`);
  const sdk = anchorTriple(target).endsWith("-simulator") ? "iphonesimulator" : "iphoneos";
  const anchor = join(work, "anchor.o");
  run("xcrun", ["--sdk", sdk, "clang", "-c", "-target", anchorTriple(target), anchorC, "-o", anchor]);
  const joined = join(work, "pc_webrtc_objc_categories.o");
  const arch = target.startsWith("aarch64") ? "arm64" : "x86_64";
  run("xcrun", ["--sdk", sdk, "ld", "-r", "-arch", arch, "-o", joined, anchor, ...objects]);
  run(ar, ["qs", archive, joined]);
  return members.length;
}

/**
 * The `--redefine-syms` file: `old new` per line. On Apple targets C names carry a leading underscore, which stays in
 * front: `_SSL_new` becomes `_PC_BSSL_SSL_new`.
 */
export function redefineSymsFile(symbols: string[], target: string): string {
  const underscore = target.includes("apple");
  return (
    symbols
      .map((symbol) => {
        const renamed = underscore && symbol.startsWith("_") ? `_${PREFIX}${symbol.slice(1)}` : `${PREFIX}${symbol}`;
        return `${symbol} ${renamed}`;
      })
      .join("\n") + "\n"
  );
}

/** One of the LLVM tools the pinned Rust toolchain ships (`llvm-tools-preview` in rust-toolchain.toml). */
export function llvmTool(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const run = (args: string[]) => {
    const result = spawnSync("rustc", args, { env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`rustc ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout;
  };
  const sysroot = run(["--print", "sysroot"]).trim();
  const host = /^host: (\S+)$/m.exec(run(["-vV"]))?.[1];
  const exe = process.platform === "win32" ? ".exe" : "";
  const tool = join(sysroot, "lib", "rustlib", host ?? hostTarget(), "bin", `${name}${exe}`);
  if (!existsSync(tool)) throw new Error(`${tool} is missing: rustup component add llvm-tools-preview`);
  return tool;
}

function run(program: string, args: string[], cwd?: string): string {
  const result = spawnSync(program, args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, cwd });
  if (result.status !== 0) {
    throw new Error(`${basename(program)} ${args.join(" ")} failed (${result.status}): ${result.stderr || result.error}`);
  }
  return result.stdout;
}

/** A fresh folder beside `final`, to be renamed into place once complete, so that other builds never see half of it. */
function scratch(final: string): string {
  const dir = `${final}.tmp-${process.pid}-${Date.now()}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Moves a complete `tmp` to `final`, unless another build got there first. */
function publish(tmp: string, final: string): void {
  try {
    renameSync(tmp, final);
  } catch (error) {
    if (!existsSync(final)) throw error;
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * How a downloaded engine's zip, `engine.zip` in `dir`, is unpacked there. Windows: its own `tar.exe` (bsdtar, which
 * reads zips), by full path: in Git Bash, as in CI, a plain `tar` is GNU tar, which reads no zip and takes `C:\…` for a
 * remote host ("Cannot connect to C: resolve failed"). The zip is named relative to `dir`, so no colon reaches a tar.
 * Elsewhere unzip.
 */
export function unpackCommand(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { program: string; args: string[]; cwd: string } {
  if (platform === "win32") {
    const windows = (env.SystemRoot || env.SYSTEMROOT || env.windir || "C:\\Windows").replace(/[\\/]+$/, "");
    return { program: `${windows}\\System32\\tar.exe`, args: ["-xf", "engine.zip"], cwd: dir };
  }
  return { program: "unzip", args: ["-o", "-q", "engine.zip"], cwd: dir };
}

async function download(target: string, dir: string): Promise<void> {
  const url = downloadUrl(target);
  console.error(`webrtc-engine: downloading ${url}`);
  const tmp = scratch(dir);
  try {
    const zip = join(tmp, "engine.zip");
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`webrtc-engine: ${url}: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(zip));
    // The zip holds `<triple>/`. Android's has Linux headers whose names differ only in case; on a Mac's or Windows'
    // file system one of each is kept, as webrtc-sys's own unpacking does.
    const unpack = unpackCommand(tmp);
    run(unpack.program, unpack.args, unpack.cwd);
    rmSync(zip);
    publish(join(tmp, webrtcTriple(target)), dir);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Links (or, for files, copies) everything of `source` into `dest` but the archive `skip`, which is written renamed. */
function mirror(source: string, dest: string, skip: string): void {
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    const to = join(dest, name);
    if (from === skip) continue;
    if (statSync(from).isDirectory()) {
      if (skip.startsWith(from + "/") || skip.startsWith(from + "\\")) {
        mkdirSync(to);
        mirror(from, to, skip);
      } else symlinkSync(from, to, process.platform === "win32" ? "junction" : "dir");
    } else copyFileSync(from, to);
  }
}

/** Writes the renamed copy of the engine in `source` for `target`, if it is not there yet. Returns its folder. */
export function renameEngine(
  source: string,
  target: string,
  env: NodeJS.ProcessEnv = process.env,
  // Fewer means the objects were not recognised (the engine defines about 3100), and the copy would still collide.
  minimum = 1000,
): string {
  source = resolve(source);
  const dest = renamedDir(source);
  if (existsSync(join(dest, MARKER))) return dest;
  const archive = join(source, engineLibrary(target));
  if (!existsSync(archive)) throw new Error(`webrtc-engine: no ${archive}`);
  const started = Date.now();
  const nm = llvmTool("llvm-nm", env);
  const objcopy = llvmTool("llvm-objcopy", env);

  const objects = ninjaObjects(readFileSync(join(source, "webrtc.ninja"), "utf8"));
  const headerDir = join(source, "include", "third_party", "boringssl", "src", "include", "openssl");
  const headers = headerNames(
    readdirSync(headerDir)
      .filter((name) => name.endsWith(".h"))
      .map((name) => readFileSync(join(headerDir, name), "utf8")),
  );
  const members = parseNm(run(nm, ["--extern-only", archive]));
  const symbols = boringsslSymbols(members, objects, headers, target.includes("apple"));
  if (symbols.length < minimum) throw new Error(`webrtc-engine: only ${symbols.length} BoringSSL symbols found in ${archive}`);

  const tmp = scratch(dest);
  try {
    mirror(source, tmp, archive);
    const list = join(tmp, "redefine-syms.txt");
    writeFileSync(list, redefineSymsFile(symbols, target));
    const renamed = join(tmp, engineLibrary(target));
    run(objcopy, [`--redefine-syms=${list}`, archive, renamed]);
    const categories = target.includes("apple-ios") ? anchorCategories(renamed, target, join(tmp, "work"), env) : 0;
    rmSync(join(tmp, "work"), { recursive: true, force: true });
    const marker = { source, target, prefix: PREFIX, version: RENAME_VERSION, symbols: symbols.length, categories };
    writeFileSync(join(tmp, MARKER), JSON.stringify(marker, null, 2) + "\n");
    publish(tmp, dest);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.error(`webrtc-engine: renamed ${symbols.length} BoringSSL symbols for ${target} in ${seconds} s: ${dest}`);
  return dest;
}

/** This checkout. */
const ROOT = resolve(import.meta.dirname, "..");

/**
 * Where the Android project takes the Java side of the engine's audio device from (app/build.gradle.kts). Copied there
 * from the engine for every Android build, never committed (docs/calls.md, "Android").
 */
export const ANDROID_JAR = "src-tauri/gen/android/app/libs/libwebrtc.jar";

/** Copies the engine's libwebrtc.jar into the Android project of the checkout `root`, unless it is the same already. */
export function copyAndroidJar(engine: string, root: string = ROOT): string {
  const from = join(engine, "libwebrtc.jar");
  if (!existsSync(from)) throw new Error(`webrtc-engine: no ${from}`);
  const to = join(root, ANDROID_JAR);
  const same = existsSync(to) && readFileSync(to).equals(readFileSync(from));
  if (!same) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  return to;
}

/** In an engine's renamed Android copy: the JNI functions of libwebrtc's Java side, one per line (src-tauri/build.rs). */
export const JNI_SYMBOLS = "jni-symbols.txt";

/**
 * The native methods of libwebrtc.jar's classes that the engine defines, as webrtc-sys 0.3.55's `configure_jni_symbols`
 * finds them (`Java_livekit_org_webrtc…`). Java finds them by name, so the app's library must keep and export them; the
 * link arguments webrtc-sys prints for that apply to webrtc-sys only, as `-ObjC` does (docs/calls.md, "Android").
 */
export function jniSymbols(members: Member[]): string[] {
  const names = members.flatMap((member) => member.defines).filter((symbol) => symbol.startsWith("Java_livekit_org_webrtc"));
  return [...new Set(names)].sort();
}

/** Writes JNI_SYMBOLS into the renamed Android copy `engine`, once. */
export function writeJniSymbols(engine: string, env: NodeJS.ProcessEnv = process.env): string {
  const file = join(engine, JNI_SYMBOLS);
  if (existsSync(file)) return file;
  const symbols = jniSymbols(parseNm(run(llvmTool("llvm-nm", env), ["--defined-only", "--extern-only", join(engine, "lib", "libwebrtc.a")])));
  if (symbols.length === 0) throw new Error(`webrtc-engine: no JNI functions in ${engine}`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, symbols.join("\n") + "\n");
  renameSync(tmp, file);
  return file;
}

/** The engine for `target`, prepared: downloaded if needed and renamed; for Android, its jar in the project of `root`. */
export async function prepareEngine(env: NodeJS.ProcessEnv, target: string, root: string = ROOT): Promise<string> {
  const { dir, download: mayDownload } = sourceDir(env, target);
  if (!existsSync(join(dir, engineLibrary(target)))) {
    if (!mayDownload) throw new Error(`webrtc-engine: LK_CUSTOM_WEBRTC has no ${engineLibrary(target)}: ${dir}`);
    await download(target, dir);
  }
  const renamed = renameEngine(dir, target, env);
  if (target.includes("android")) {
    writeJniSymbols(renamed, env);
    copyAndroidJar(renamed, root);
  }
  return renamed;
}

/**
 * The environment for a build for `target`: LK_CUSTOM_WEBRTC at the renamed engine, and PC_WEBRTC_TARGET naming the
 * target it is for, so that a nested build for another target (Tauri's runner for iOS or Android) prepares its own.
 * PC_WEBRTC_SKIP=1 leaves the environment as it is, for a build without the feature `calls-media`.
 */
export async function engineEnv(env: NodeJS.ProcessEnv, target: string, root: string = ROOT): Promise<NodeJS.ProcessEnv> {
  if (env.PC_WEBRTC_SKIP === "1") return env;
  if (env.PC_WEBRTC_TARGET === target && env.LK_CUSTOM_WEBRTC) return env;
  try {
    webrtcTriple(target);
  } catch {
    // A target with no engine (32-bit Android, wasm): the build fails in webrtc-sys if it needs one.
    return env;
  }
  const dir = await prepareEngine(env, target, root);
  return { ...env, LK_CUSTOM_WEBRTC: dir, PC_WEBRTC_TARGET: target };
}

if (import.meta.main) {
  const target = process.argv[2] ?? hostTarget();
  const { LK_CUSTOM_WEBRTC, PC_WEBRTC_TARGET, ...env } = process.env;
  const own = PC_WEBRTC_TARGET === undefined && LK_CUSTOM_WEBRTC ? { LK_CUSTOM_WEBRTC } : {};
  console.log(await prepareEngine({ ...env, ...own }, target));
}
