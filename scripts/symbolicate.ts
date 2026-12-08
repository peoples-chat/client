// SPDX-License-Identifier: AGPL-3.0-only
// Ours, no White Noise source (#1098). Names the frames of a crash report of a release build:
//   npm run symbolicate -- <report> --version X.Y.Z            fetches the release's symbols zip, else the run's artifact (`gh`)
//   npm run symbolicate -- <report> --symbols <folder>         uses symbols that are here (dist-app/*-symbols)
// A report is a macOS or iOS .ips (JSON, macOS 12 and iOS 15 or later) or an Android tombstone (or logcat's copy of
// one). Only the frames of the app's own binary are looked up; the others keep what the report says.
// See docs/release/README.md, "Symbols".
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { androidTools, DevError, thisComputer } from "./dev.ts";
import { elfBuildId, machoUuids, plainId } from "./symbols.ts";

export type Platform = "macos" | "ios" | "android";

/** The app's binary, by platform: the name a crash report gives it. */
export const BINARIES: Record<Platform, string> = { macos: "peoples-chat", ios: "peoples.chat", android: "libpeoples_chat_lib.so" };

export interface Frame {
  index: number;
  image: string;
  /** For Mach-O the address in memory; for ELF the offset in the file (`pc` of a tombstone). */
  address: bigint;
  symbol?: string;
}

export interface Thread {
  name: string;
  crashed: boolean;
  frames: Frame[];
}

export interface Report {
  platform: Platform;
  /** The app's binary: its UUID or build id (plainId), its architecture, and where it was loaded (Mach-O). */
  binary?: { id: string; arch: string; base: bigint };
  threads: Thread[];
}

const hex = (value: bigint) => `0x${value.toString(16)}`;

/** An .ips: a line of JSON (the header), then the report as JSON. */
export function parseIps(text: string): Report {
  const newline = text.indexOf("\n");
  let header: { os_version?: string; bug_type?: string };
  let body: {
    usedImages?: { name?: string; uuid?: string; arch?: string; base?: number }[];
    threads?: { name?: string; queue?: string; triggered?: boolean; frames?: { imageIndex: number; imageOffset: number; symbol?: string; symbolLocation?: number }[] }[];
  };
  try {
    header = JSON.parse(text.slice(0, newline));
    body = JSON.parse(text.slice(newline + 1));
  } catch {
    throw new DevError("not an .ips report: the first line and the rest must be JSON (macOS 12 or iOS 15 and later)");
  }
  const platform: Platform = /^(iPhone OS|iOS|iPadOS)/.test(header.os_version ?? "") ? "ios" : "macos";
  const images = body.usedImages ?? [];
  const ours = images.find(({ name }) => name === BINARIES[platform]);
  return {
    platform,
    binary: ours?.uuid ? { id: plainId(ours.uuid), arch: ours.arch ?? "arm64", base: BigInt(ours.base ?? 0) } : undefined,
    threads: (body.threads ?? []).map((thread, number) => ({
      name: thread.name ?? thread.queue ?? `Thread ${number}`,
      crashed: thread.triggered === true,
      frames: (thread.frames ?? []).map((frame, index) => {
        const image = images[frame.imageIndex];
        const symbol = frame.symbol ? `${frame.symbol} + ${frame.symbolLocation ?? 0}` : undefined;
        return { index, image: image?.name ?? "???", address: BigInt(image?.base ?? 0) + BigInt(frame.imageOffset), symbol };
      }),
    })),
  };
}

/** A tombstone: `#00 pc 00000000012a4f6c  /data/app/.../lib/arm64/libpeoples_chat_lib.so (symbol+12) (BuildId: ab12…)`. */
export function parseTombstone(text: string): Report {
  const threads: Thread[] = [];
  let name = "";
  let binary: Report["binary"];
  for (const line of text.split("\n")) {
    const thread = /pid: \d+, tid: (\d+), name: (.+?)(?:\s+>>>|$)/.exec(line);
    if (thread) name = `${thread[2]!.trim()} (tid ${thread[1]})`;
    if (/\bbacktrace:\s*$/.test(line)) {
      threads.push({ name: name || `Thread ${threads.length}`, crashed: threads.length === 0, frames: [] });
    }
    const frame = /#(\d+) pc ([0-9a-f]+)\s+(\S+)(?: \(offset 0x[0-9a-f]+\))?(?: \((?!BuildId)(.+?)\))?(?: \(BuildId: ([0-9a-f]+)\))?/.exec(line);
    if (!frame) continue;
    if (threads.length === 0) threads.push({ name: name || "Thread 0", crashed: true, frames: [] });
    const image = basename(frame[3]!.split("!").at(-1)!);
    if (image === BINARIES.android && frame[5]) binary = { id: frame[5], arch: "arm64", base: 0n };
    threads.at(-1)!.frames.push({ index: Number(frame[1]), image, address: BigInt(`0x${frame[2]}`), symbol: frame[4] });
  }
  if (threads.length === 0) throw new DevError("not a crash report: no .ips JSON and no tombstone frames (#00 pc …)");
  return { platform: "android", binary, threads };
}

export function parseReport(text: string): Report {
  return text.trimStart().startsWith("{") ? parseIps(text.trimStart()) : parseTombstone(text);
}

/** The workflow's symbols artifacts that may hold the binary's symbols (build.yml): `symbols-<version>-<build>`. */
export function artifactNames(platform: Platform, arch: string, version: string): string[] {
  const builds = {
    macos: arch === "x86_64" ? ["x86_64-apple-darwin"] : ["aarch64-apple-darwin", "macos-appstore"],
    ios: ["aarch64-apple-ios"],
    android: ["aarch64-linux-android"],
  }[platform];
  return builds.map((build) => `symbols-${version}-${build}`);
}

/** The symbol files in a folder, by id: the DWARF files of .dSYMs, and ELF files with a build id. */
export function symbolFiles(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (path: string) => {
    for (const entry of readdirSync(path)) {
      const child = join(path, entry);
      if (statSync(child).isDirectory()) walk(child);
      else {
        const bytes = readFileSync(child);
        try {
          if (bytes.readUInt32BE(0) === 0x7f454c46) {
            const id = elfBuildId(bytes);
            if (id) found.set(id, child);
            // An artifact of one .dSYM holds its contents without the .dSYM folder.
          } else if (child.includes("Contents/Resources/DWARF/")) {
            for (const id of Object.values(machoUuids(bytes))) found.set(id, child);
          }
        } catch {
          // Not a binary of ours.
        }
      }
    }
  };
  walk(folder);
  return found;
}

/** The symbolizer's command for the app's frames. */
export function symbolizer(platform: Platform, file: string, binary: NonNullable<Report["binary"]>, addresses: bigint[], ndk = ""): string[] {
  if (platform === "android") {
    const tool = join(ndk, "toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-symbolizer");
    return [tool, "--output-style=JSON", "--functions=linkage", "--demangle", "--inlining", `--obj=${file}`, ...addresses.map(hex)];
  }
  return ["atos", "-arch", binary.arch, "-o", file, "-l", hex(binary.base), "-i", ...addresses.map(hex)];
}

/** What the symbolizer printed, as a name per address (inlined calls first, joined by " ← "). */
export function readSymbolizer(platform: Platform, output: string, addresses: bigint[]): Map<bigint, string> {
  const names = new Map<bigint, string>();
  if (platform === "android") {
    // A JSON array of all addresses (an object per line from older versions).
    type Entry = { Address: string; Symbol?: { FunctionName: string; FileName: string; Line: number }[] };
    const lines = output.split("\n").filter((line) => /^\s*[[{]/.test(line));
    for (const entry of lines.flatMap((line) => [JSON.parse(line) as Entry | Entry[]].flat())) {
      const frames = (entry.Symbol ?? []).filter(({ FunctionName }) => FunctionName && FunctionName !== "??");
      if (frames.length > 0) {
        names.set(BigInt(entry.Address), frames.map(({ FunctionName, FileName, Line }) => `${FunctionName} (${basename(FileName)}:${Line})`).join(" ← "));
      }
    }
    return names;
  }
  // atos -i: one line per frame, inlined ones first, and an empty line after each address.
  const groups = output.split(/\n\s*\n/).map((group) => group.split("\n").map((line) => line.trim()).filter(Boolean));
  addresses.forEach((address, index) => {
    const lines = (groups[index] ?? []).filter((line) => !/^0x[0-9a-f]+$/.test(line));
    if (lines.length > 0) names.set(address, lines.map((line) => line.replace(/ \(in [^)]+\)/, "")).join(" ← "));
  });
  return names;
}

/** The report as text, each of the app's frames named. */
export function render(report: Report, names: Map<bigint, string>): string {
  const ours = BINARIES[report.platform];
  const width = Math.max(0, ...report.threads.flatMap(({ frames }) => frames.map(({ image }) => image.length)));
  const threads = [...report.threads].sort((a, b) => Number(b.crashed) - Number(a.crashed));
  return threads
    .map(({ name, crashed, frames }) => {
      const lines = frames.map(({ index, image, address, symbol }) => {
        const named = image === ours ? (names.get(address) ?? symbol ?? "?") : (symbol ?? "");
        return `  #${String(index).padStart(2, "0")} ${image.padEnd(width)} ${hex(address).padEnd(18)} ${named}`.trimEnd();
      });
      return [`${name}${crashed ? " (crashed)" : ""}`, ...lines].join("\n");
    })
    .join("\n\n");
}

// Fetching

function gh(args: string[]): Buffer {
  const { status, stdout, stderr, error } = spawnSync("gh", args, { maxBuffer: 2 * 1024 * 1024 * 1024 });
  if (status !== 0) throw new DevError(`gh ${args.join(" ")} failed: ${error?.message ?? stderr.toString().trim()}`);
  return stdout;
}

/** The release's copy of an artifact: `symbols-<version>-<build>.zip`, attached to the GitHub release `v<version>` by
 * the workflow's release job, and kept as long as the release. Undefined when the release has none. */
function releaseSymbols(name: string, version: string, folder: string): string | undefined {
  mkdirSync(folder, { recursive: true });
  const download = spawnSync("gh", ["release", "download", `v${version}`, "--pattern", `${name}.zip`, "--dir", folder]);
  if (download.status !== 0) return undefined;
  const unzip = spawnSync("unzip", ["-q", "-o", `${name}.zip`], { cwd: folder });
  if (unzip.status !== 0) throw new DevError(`the release asset ${name}.zip could not be unpacked`);
  rmSync(join(folder, `${name}.zip`));
  return folder;
}

/** Looks for the symbols in the release's assets first, then in the run artifacts (kept 90 days), newest first, until
 * one has the binary's id. */
function fetchSymbols(report: Report, version: string, work: string): string | undefined {
  const { id, arch } = report.binary!;
  for (const name of artifactNames(report.platform, arch, version)) {
    const fromRelease = releaseSymbols(name, version, join(work, `release-${name}`));
    const released = fromRelease && symbolFiles(fromRelease).get(id);
    if (released) {
      console.error(`symbolicate: symbols from ${name}.zip of the release v${version}`);
      return released;
    }
  }
  for (const name of artifactNames(report.platform, arch, version)) {
    const list = JSON.parse(gh(["api", `repos/{owner}/{repo}/actions/artifacts?name=${name}&per_page=100`]).toString()) as {
      artifacts: { id: number; expired: boolean; created_at: string }[];
    };
    const artifacts = list.artifacts.filter(({ expired }) => !expired).sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const artifact of artifacts) {
      const folder = join(work, String(artifact.id));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "artifact.zip"), gh(["api", `repos/{owner}/{repo}/actions/artifacts/${artifact.id}/zip`]));
      const unzip = spawnSync("unzip", ["-q", "-o", "artifact.zip"], { cwd: folder });
      if (unzip.status !== 0) throw new DevError(`the artifact ${name} (${artifact.id}) could not be unpacked`);
      rmSync(join(folder, "artifact.zip"));
      const file = symbolFiles(folder).get(id);
      if (file) {
        console.error(`symbolicate: symbols from ${name}, artifact ${artifact.id} of ${artifact.created_at}`);
        return file;
      }
    }
  }
  return undefined;
}

export function parseArgs(args: string[]): { report: string; version?: string; symbols?: string } {
  const value = (flag: string) => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
  };
  const report = args.find((arg, index) => !arg.startsWith("--") && !["--version", "--symbols"].includes(args[index - 1] ?? ""));
  const [version, symbols] = [value("--version"), value("--symbols")];
  if (!report || (!version && !symbols)) {
    throw new DevError("usage: npm run symbolicate -- <report> (--version X.Y.Z | --symbols <folder>)");
  }
  return { report, version, symbols };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const report = parseReport(readFileSync(options.report, "utf8"));
  if (!report.binary) throw new DevError(`the report has no frame or image of ${BINARIES[report.platform]}: nothing to look up`);
  const work = mkdtempSync(join(tmpdir(), "peoples-chat-symbols-"));
  try {
    const file = options.symbols ? symbolFiles(options.symbols).get(report.binary.id) : fetchSymbols(report, options.version!, work);
    if (!file) {
      throw new DevError(`no symbols for ${BINARIES[report.platform]} ${report.binary.id} in ${options.symbols ?? `the release or the artifacts of ${options.version}`}`);
    }
    const ours = BINARIES[report.platform];
    const addresses = [...new Set(report.threads.flatMap(({ frames }) => frames.filter(({ image }) => image === ours).map(({ address }) => address)))];
    const ndk = report.platform === "android" ? androidTools(thisComputer()).env.NDK_HOME : "";
    const [program, ...args] = symbolizer(report.platform, file, report.binary, addresses, ndk);
    if (report.platform === "android" && !existsSync(program!)) throw new DevError(`${program} is missing: install the NDK`);
    const { status, stdout, stderr } = spawnSync(program!, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (status !== 0) throw new DevError(`${program} failed: ${stderr.trim()}`);
    console.log(render(report, readSymbolizer(report.platform, stdout, addresses)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("scripts/symbolicate.ts")) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof DevError)) throw error;
    console.error(`symbolicate: ${error.message}`);
    process.exit(1);
  }
}
