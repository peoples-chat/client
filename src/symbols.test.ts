// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// Release symbols (#1098): scripts/symbols.ts (symbol files, the Linux split) and scripts/symbolicate.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  artifactNames,
  parseArgs,
  parseIps,
  parseReport,
  parseTombstone,
  readSymbolizer,
  render,
  symbolFiles,
  symbolizer,
} from "../scripts/symbolicate";
import { elfBuildId, hasSymbolTable, linuxFiles, machoUuids, plainId, splitSteps } from "../scripts/symbols";

const [NULL, PROGBITS, SYMTAB, STRTAB, NOTE, DYNSYM] = [0, 1, 2, 3, 7, 11];

/** An ELF file with sections of these types, as a little-endian 64-bit or a big-endian 32-bit file has them. A NOTE
 *  section holds a GNU build id. */
function elf(types: number[], { wide = true, buildId = "c0ffee00112233" } = {}): Buffer {
  const [headerSize, entrySize] = wide ? [64, 64] : [52, 40];
  const id = Buffer.from(buildId, "hex");
  const note = Buffer.alloc(12 + 4 + Math.ceil(id.length / 4) * 4);
  const u32 = (buffer: Buffer, value: number, at: number) => (wide ? buffer.writeUInt32LE(value, at) : buffer.writeUInt32BE(value, at));
  u32(note, 4, 0);
  u32(note, id.length, 4);
  u32(note, 3, 8);
  note.write("GNU\0", 12, "latin1");
  id.copy(note, 16);
  const notes = headerSize + types.length * entrySize;
  const bytes = Buffer.concat([Buffer.alloc(notes), note]);
  bytes.writeUInt32BE(0x7f454c46, 0);
  bytes[4] = wide ? 2 : 1;
  bytes[5] = wide ? 1 : 2;
  if (wide) {
    bytes.writeBigUInt64LE(BigInt(headerSize), 0x28);
    bytes.writeUInt16LE(entrySize, 0x3a);
    bytes.writeUInt16LE(types.length, 0x3c);
  } else {
    bytes.writeUInt32BE(headerSize, 0x20);
    bytes.writeUInt16BE(entrySize, 0x2e);
    bytes.writeUInt16BE(types.length, 0x30);
  }
  types.forEach((type, index) => {
    const at = headerSize + index * entrySize;
    u32(bytes, type, at + 4);
    if (type !== NOTE) return;
    if (wide) {
      bytes.writeBigUInt64LE(BigInt(notes), at + 0x18);
      bytes.writeBigUInt64LE(BigInt(note.length), at + 0x20);
    } else {
      bytes.writeUInt32BE(notes, at + 0x10);
      bytes.writeUInt32BE(note.length, at + 0x14);
    }
  });
  return bytes;
}

/** A thin 64-bit Mach-O file with a UUID, or a universal one of two. */
function macho(uuid: string, cpu = 0x0100000c): Buffer {
  const bytes = Buffer.alloc(32 + 8 + 24);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(cpu, 4);
  bytes.writeUInt32LE(2, 16);
  bytes.writeUInt32LE(0x19, 32); // LC_SEGMENT_64, skipped
  bytes.writeUInt32LE(8, 36);
  bytes.writeUInt32LE(0x1b, 40);
  bytes.writeUInt32LE(24, 44);
  Buffer.from(plainId(uuid), "hex").copy(bytes, 48);
  return bytes;
}

function universal(...files: Buffer[]): Buffer {
  const header = Buffer.alloc(8 + files.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(files.length, 4);
  let offset = header.length;
  files.forEach((file, index) => {
    header.writeUInt32BE(offset, 8 + index * 20 + 8);
    header.writeUInt32BE(file.length, 8 + index * 20 + 12);
    offset += file.length;
  });
  return Buffer.concat([header, ...files]);
}

describe("symbol files", () => {
  it("tells a library with its symbol table from a stripped one", () => {
    expect(hasSymbolTable(elf([NULL, PROGBITS, DYNSYM, STRTAB, SYMTAB, STRTAB]))).toBe(true);
    // Stripped: the dynamic symbols the system's loader and JNI use stay.
    expect(hasSymbolTable(elf([NULL, PROGBITS, DYNSYM, STRTAB]))).toBe(false);
    expect(hasSymbolTable(elf([NULL, SYMTAB], { wide: false }))).toBe(true);
    expect(hasSymbolTable(elf([NULL, DYNSYM], { wide: false }))).toBe(false);
    expect(() => hasSymbolTable(Buffer.alloc(100))).toThrow("not an ELF file");
    expect(() => hasSymbolTable(elf([NULL, DYNSYM, DYNSYM]).subarray(0, 100))).toThrow("cut off");
  });

  it("reads the GNU build id a tombstone names, in 64 and 32 bits", () => {
    expect(elfBuildId(elf([NULL, NOTE, SYMTAB], { buildId: "0123456789abcdef0123456789abcdef01234567" }))).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(elfBuildId(elf([NULL, NOTE], { wide: false, buildId: "a1b2c3" }))).toBe("a1b2c3");
    expect(elfBuildId(elf([NULL, SYMTAB]))).toBeUndefined();
  });

  it("reads the UUID an .ips names, of each architecture", () => {
    const arm = "8F3C2A10-1B2C-3D4E-5F60-718293A4B5C6";
    const intel = "00112233-4455-6677-8899-AABBCCDDEEFF";
    expect(machoUuids(macho(arm))).toEqual({ arm64: "8f3c2a101b2c3d4e5f60718293a4b5c6" });
    expect(machoUuids(universal(macho(arm), macho(intel, 0x01000007)))).toEqual({
      arm64: "8f3c2a101b2c3d4e5f60718293a4b5c6",
      x86_64: "00112233445566778899aabbccddeeff",
    });
    expect(() => machoUuids(Buffer.from("#!/bin/sh\n"))).toThrow("not a Mach-O file");
  });

  it("finds the symbol files of a folder by id: .dSYMs, also unpacked from an artifact, and ELF files", () => {
    const root = mkdtempSync(join(tmpdir(), "peoples-chat-symbols-"));
    try {
      const dwarf = (folder: string) => join(root, folder, "Contents/Resources/DWARF");
      mkdirSync(dwarf("a/peoples-chat.dSYM"), { recursive: true });
      mkdirSync(dwarf("b"), { recursive: true });
      writeFileSync(join(dwarf("a/peoples-chat.dSYM"), "peoples-chat"), macho("11111111-1111-1111-1111-111111111111"));
      writeFileSync(join(dwarf("b"), "peoples.chat"), macho("22222222-2222-2222-2222-222222222222"));
      writeFileSync(join(root, "libpeoples_chat_lib.so"), elf([NULL, NOTE, SYMTAB], { buildId: "abcdef" }));
      // The stripped app itself has the same UUID, but no names: only a .dSYM's DWARF file counts.
      writeFileSync(join(root, "peoples-chat"), macho("33333333-3333-3333-3333-333333333333"));
      writeFileSync(join(root, "notes.txt"), "not a binary");
      expect(Object.fromEntries(symbolFiles(root))).toEqual({
        "11111111111111111111111111111111": join(dwarf("a/peoples-chat.dSYM"), "peoples-chat"),
        "22222222222222222222222222222222": join(dwarf("b"), "peoples.chat"),
        abcdef: join(root, "libpeoples_chat_lib.so"),
      });
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("splits the Linux app's symbols into a .debug file the binary links to", () => {
    const { binary, debug } = linuxFiles("/repo", "x86_64-unknown-linux-gnu");
    expect(binary).toBe("/repo/src-tauri/target/x86_64-unknown-linux-gnu/release/peoples-chat");
    expect(debug).toBe(`${binary}.debug`);
    expect(splitSteps(binary, debug)).toEqual([
      ["objcopy", "--only-keep-debug", binary, debug],
      ["objcopy", "--strip-all", binary],
      ["objcopy", `--add-gnu-debuglink=${debug}`, binary],
    ]);
  });
});

/** An .ips as macOS 15 writes it, cut down to what is read. */
const IPS = [
  JSON.stringify({ app_name: "peoples-chat", bug_type: "309", os_version: "macOS 15.6 (24G84)", bundleID: "dk.alexandra.peoples.chat" }),
  JSON.stringify(
    {
      cpuType: "ARM-64",
      threads: [
        { id: 1, queue: "com.apple.main-thread", frames: [{ imageOffset: 0x1000, imageIndex: 1 }] },
        {
          id: 2,
          triggered: true,
          name: "tokio-runtime-worker",
          frames: [
            { imageOffset: 0x9f24, symbol: "__pthread_kill", symbolLocation: 8, imageIndex: 0 },
            { imageOffset: 0x2a4f6c, imageIndex: 1 },
            { imageOffset: 0x2a5000, imageIndex: 1 },
          ],
        },
      ],
      usedImages: [
        { source: "P", arch: "arm64e", base: 6_000_000_000, name: "libsystem_kernel.dylib", uuid: "aaaa" },
        { source: "P", arch: "arm64", base: 0x100000000, name: "peoples-chat", uuid: "8F3C2A10-1B2C-3D4E-5F60-718293A4B5C6", path: "/Applications/peoples.chat.app/Contents/MacOS/peoples-chat" },
      ],
    },
    null,
    2,
  ),
].join("\n");

const TOMBSTONE = `*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***
Build fingerprint: 'google/husky/husky:15/AP4A.250105.002/12701944:user/release-keys'
ABI: 'arm64'
pid: 12345, tid: 12399, name: tokio-runtime-w  >>> dk.alexandra.peoples.chat <<<
signal 6 (SIGABRT), code -1 (SI_QUEUE), fault addr --------
backtrace:
      #00 pc 000000000005c0e8  /apex/com.android.runtime/lib64/bionic/libc.so (abort+168) (BuildId: 1a2b3c)
      #01 pc 00000000012a4f6c  /data/app/~~Xy==/dk.alexandra.peoples.chat-Ab==/lib/arm64/libpeoples_chat_lib.so (BuildId: 0123456789abcdef)
      #02 pc 00000000012a5000  /data/app/~~Xy==/dk.alexandra.peoples.chat-Ab==/base.apk!libpeoples_chat_lib.so (offset 0x4000) (BuildId: 0123456789abcdef)
--- --- --- --- --- --- --- --- --- --- --- --- --- --- --- ---
pid: 12345, tid: 12345, name: le.peoples.chat  >>> dk.alexandra.peoples.chat <<<
backtrace:
      #00 pc 00000000000a1b2c  /apex/com.android.runtime/lib64/bionic/libc.so (__epoll_pwait+8) (BuildId: 1a2b3c)
`;

describe("crash reports", () => {
  it("reads an .ips: the app's UUID, where it was loaded, and each thread's frames", () => {
    const report = parseIps(IPS);
    expect(report.platform).toBe("macos");
    expect(report.binary).toEqual({ id: "8f3c2a101b2c3d4e5f60718293a4b5c6", arch: "arm64", base: 0x100000000n });
    expect(report.threads.map(({ name, crashed }) => [name, crashed])).toEqual([
      ["com.apple.main-thread", false],
      ["tokio-runtime-worker", true],
    ]);
    expect(report.threads[1]!.frames).toEqual([
      { index: 0, image: "libsystem_kernel.dylib", address: 6_000_000_000n + 0x9f24n, symbol: "__pthread_kill + 8" },
      { index: 1, image: "peoples-chat", address: 0x1002a4f6cn, symbol: undefined },
      { index: 2, image: "peoples-chat", address: 0x1002a5000n, symbol: undefined },
    ]);
    // iOS names its binary after the product.
    const ios = IPS.replace("macOS 15.6 (24G84)", "iPhone OS 18.5 (22F76)").replace('"name": "peoples-chat"', '"name": "peoples.chat"');
    expect(parseReport(ios)).toMatchObject({ platform: "ios", binary: { id: "8f3c2a101b2c3d4e5f60718293a4b5c6" } });
    // An older text report, or anything else, is refused with a reason.
    expect(() => parseIps("Process: peoples-chat [123]\n{")).toThrow("not an .ips report");
  });

  it("reads a tombstone, also from the APK and from logcat, with the library's build id", () => {
    const report = parseTombstone(TOMBSTONE);
    expect(report).toMatchObject({ platform: "android", binary: { id: "0123456789abcdef", arch: "arm64", base: 0n } });
    expect(report.threads.map(({ name, crashed }) => [name, crashed])).toEqual([
      ["tokio-runtime-w (tid 12399)", true],
      ["le.peoples.chat (tid 12345)", false],
    ]);
    expect(report.threads[0]!.frames).toEqual([
      { index: 0, image: "libc.so", address: 0x5c0e8n, symbol: "abort+168" },
      { index: 1, image: "libpeoples_chat_lib.so", address: 0x12a4f6cn, symbol: undefined },
      { index: 2, image: "libpeoples_chat_lib.so", address: 0x12a5000n, symbol: undefined },
    ]);
    const logcat = TOMBSTONE.split("\n").map((line) => `12-08 05:10:00.123 12400 12400 F DEBUG   : ${line}`).join("\n");
    expect(parseReport(logcat)).toEqual(report);
    expect(() => parseReport("hello")).toThrow("not a crash report");
  });

  it("asks atos and llvm-symbolizer for the app's frames, and reads their answers", () => {
    const mac = parseIps(IPS);
    const addresses = [0x1002a4f6cn, 0x1002a5000n];
    expect(symbolizer("macos", "/s/peoples-chat", mac.binary!, addresses)).toEqual([
      "atos", "-arch", "arm64", "-o", "/s/peoples-chat", "-l", "0x100000000", "-i", "0x1002a4f6c", "0x1002a5000",
    ]);
    // atos -i: the inlined frames first, an empty line after each address; an address it cannot name comes back as is.
    const atos = "core::option::unwrap_failed (in peoples-chat) (option.rs:2015)\npeoples_chat_lib::runtime::start (in peoples-chat) (mod.rs:88)\n\n0x1002a5000\n\n";
    expect(readSymbolizer("macos", atos, addresses)).toEqual(
      new Map([[0x1002a4f6cn, "core::option::unwrap_failed (option.rs:2015) ← peoples_chat_lib::runtime::start (mod.rs:88)"]]),
    );

    const android = parseTombstone(TOMBSTONE);
    expect(symbolizer("android", "/s/lib.so", android.binary!, [0x12a4f6cn], "/ndk")).toEqual([
      "/ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin/llvm-symbolizer",
      "--output-style=JSON", "--functions=linkage", "--demangle", "--inlining", "--obj=/s/lib.so", "0x12a4f6c",
    ]);
    const json = [
      { Address: "0x12a4f6c", ModuleName: "/s/lib.so", Symbol: [{ FunctionName: "peoples_chat_lib::calls::hang_up", FileName: "/build/src/calls/mod.rs", Line: 42, Column: 9 }] },
      { Address: "0x12a5000", ModuleName: "/s/lib.so", Symbol: [{ FunctionName: "??", FileName: "??", Line: 0 }] },
    ];
    const named = new Map([[0x12a4f6cn, "peoples_chat_lib::calls::hang_up (mod.rs:42)"]]);
    // NDK 29's llvm-symbolizer prints one array; older ones an object per line.
    expect(readSymbolizer("android", `${JSON.stringify(json)}\n`, [0x12a4f6cn, 0x12a5000n])).toEqual(named);
    expect(readSymbolizer("android", json.map((entry) => JSON.stringify(entry)).join("\n"), [0x12a4f6cn, 0x12a5000n])).toEqual(named);
  });

  it("prints every thread, the crashed one first, with the app's frames named and the others as reported", () => {
    const text = render(parseIps(IPS), new Map([[0x1002a4f6cn, "peoples_chat_lib::runtime::start (mod.rs:88)"]]));
    expect(text.split("\n")).toEqual([
      "tokio-runtime-worker (crashed)",
      "  #00 libsystem_kernel.dylib 0x165a15b24        __pthread_kill + 8",
      "  #01 peoples-chat           0x1002a4f6c        peoples_chat_lib::runtime::start (mod.rs:88)",
      "  #02 peoples-chat           0x1002a5000        ?",
      "",
      "com.apple.main-thread",
      "  #00 peoples-chat           0x100001000        ?",
    ]);
  });

  it("finds the artifacts of the version, for the report's platform and processor", () => {
    expect(artifactNames("macos", "arm64", "0.1.8")).toEqual(["symbols-0.1.8-aarch64-apple-darwin", "symbols-0.1.8-macos-appstore"]);
    expect(artifactNames("android", "arm64", "0.1.8")).toEqual(["symbols-0.1.8-aarch64-linux-android"]);
  });

  it("takes a report and a version or a folder", () => {
    expect(parseArgs(["crash.ips", "--version", "0.1.8"])).toEqual({ report: "crash.ips", version: "0.1.8", symbols: undefined });
    expect(parseArgs(["--symbols", "dist-app/x-symbols", "tombstone_03"])).toEqual({ report: "tombstone_03", version: undefined, symbols: "dist-app/x-symbols" });
    expect(() => parseArgs(["crash.ips"])).toThrow("usage");
    expect(() => parseArgs(["--version", "0.1.8"])).toThrow("usage");
  });
});
