// SPDX-License-Identifier: AGPL-3.0-only
// Ours, no White Noise source: release builds ship without symbols and keep them beside the app (#1098).
// What a symbol file is (ELF build ids, Mach-O UUIDs), and the Linux build's split:
// `node scripts/symbols.ts split <target>`, run by Tauri before it bundles (build.yml, build-desktop). See
// docs/release/README.md, "Symbols".
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DevError } from "./dev.ts";

// ELF (Android's library, the Linux app)

const SHT_SYMTAB = 2;
const SHT_NOTE = 7;
const NT_GNU_BUILD_ID = 3;

interface Section {
  type: number;
  offset: number;
  size: number;
}

function elfSections(elf: Buffer): { sections: Section[]; little: boolean } {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46) throw new DevError("not an ELF file");
  const wide = elf[4] === 2;
  const little = elf[5] === 1;
  const u16 = (at: number) => (little ? elf.readUInt16LE(at) : elf.readUInt16BE(at));
  const u32 = (at: number) => (little ? elf.readUInt32LE(at) : elf.readUInt32BE(at));
  const u64 = (at: number) => Number(little ? elf.readBigUInt64LE(at) : elf.readBigUInt64BE(at));
  const offset = wide ? u64(0x28) : u32(0x20);
  const [size, count] = wide ? [u16(0x3a), u16(0x3c)] : [u16(0x2e), u16(0x30)];
  const sections: Section[] = [];
  for (let index = 0; index < count; index++) {
    const header = offset + index * size;
    if (header + (wide ? 0x28 : 0x18) > elf.length) throw new DevError("the ELF file's section headers are cut off");
    sections.push({
      type: u32(header + 4),
      offset: wide ? u64(header + 0x18) : u32(header + 0x10),
      size: wide ? u64(header + 0x20) : u32(header + 0x14),
    });
  }
  return { sections, little };
}

/** Whether the ELF file still has its symbol table (`.symtab`). `.dynsym`, which the system's loader and JNI find
 *  functions by, is another section, and a stripped library keeps it. */
export function hasSymbolTable(elf: Buffer): boolean {
  return elfSections(elf).sections.some(({ type }) => type === SHT_SYMTAB);
}

/** The GNU build id, in lowercase hex, as an Android tombstone prints it after `BuildId:`. */
export function elfBuildId(elf: Buffer): string | undefined {
  const { sections, little } = elfSections(elf);
  const u32 = (at: number) => (little ? elf.readUInt32LE(at) : elf.readUInt32BE(at));
  const align = (n: number) => (n + 3) & ~3;
  for (const { offset, size } of sections.filter(({ type }) => type === SHT_NOTE)) {
    let at = offset;
    while (at + 12 <= offset + size && at + 12 <= elf.length) {
      const [names, descs, type] = [u32(at), u32(at + 4), u32(at + 8)];
      const name = elf.subarray(at + 12, at + 12 + names).toString("latin1");
      const desc = at + 12 + align(names);
      if (type === NT_GNU_BUILD_ID && name === "GNU\0" && desc + descs <= elf.length) {
        return elf.subarray(desc, desc + descs).toString("hex");
      }
      at = desc + align(descs);
    }
  }
  return undefined;
}

// Mach-O (the macOS app, the iOS app; the DWARF file inside a .dSYM)

const LC_UUID = 0x1b;
const CPU_TYPES: Record<number, string> = { 0x0100000c: "arm64", 0x01000007: "x86_64" };

/** The UUID of each architecture in a Mach-O file, lowercase without dashes, as `arch` → `uuid`. */
export function machoUuids(file: Buffer): Record<string, string> {
  if (file.length < 8) throw new DevError("not a Mach-O file");
  // A universal file: big-endian count, then (cputype, cpusubtype, offset, size, align) per architecture.
  if (file.readUInt32BE(0) === 0xcafebabe) {
    const result: Record<string, string> = {};
    for (let index = 0; index < file.readUInt32BE(4); index++) {
      const entry = 8 + index * 20;
      Object.assign(result, machoUuids(file.subarray(file.readUInt32BE(entry + 8), file.readUInt32BE(entry + 8) + file.readUInt32BE(entry + 12))));
    }
    return result;
  }
  const magic = file.readUInt32LE(0);
  if (magic !== 0xfeedfacf && magic !== 0xfeedface) throw new DevError("not a Mach-O file");
  const arch = CPU_TYPES[file.readUInt32LE(4)] ?? `cpu-${file.readUInt32LE(4).toString(16)}`;
  let at = magic === 0xfeedfacf ? 32 : 28;
  for (let index = 0; index < file.readUInt32LE(16); index++) {
    if (at + 8 > file.length) throw new DevError("the Mach-O file's load commands are cut off");
    const [command, size] = [file.readUInt32LE(at), file.readUInt32LE(at + 4)];
    if (command === LC_UUID) return { [arch]: file.subarray(at + 8, at + 24).toString("hex") };
    at += size;
  }
  return {};
}

/** A UUID or build id as this file compares them: lowercase hex, no dashes. */
export function plainId(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

// The Linux split

/** The release binary of a desktop build, and where its symbols go. */
export function linuxFiles(root: string, target: string) {
  const binary = join(root, "src-tauri/target", target, "release/peoples-chat");
  return { binary, debug: `${binary}.debug` };
}

/** objcopy's steps: copy the symbols out, strip the binary, and leave it a link to them (gdb finds them by it). */
export function splitSteps(binary: string, debug: string): string[][] {
  return [
    ["objcopy", "--only-keep-debug", binary, debug],
    ["objcopy", "--strip-all", binary],
    ["objcopy", `--add-gnu-debuglink=${debug}`, binary],
  ];
}

function split(root: string, target: string | undefined) {
  if (!target || !target.includes("-linux-")) throw new DevError("usage: node scripts/symbols.ts split <linux target>");
  const { binary, debug } = linuxFiles(root, target);
  if (!existsSync(binary)) throw new DevError(`${binary} is not there: build first`);
  if (!hasSymbolTable(readFileSync(binary))) {
    throw new DevError(`${binary} has no symbol table: build it with CARGO_PROFILE_RELEASE_STRIP=none`);
  }
  for (const [program, ...args] of splitSteps(binary, debug)) {
    const { status, stderr } = spawnSync(program!, args, { encoding: "utf8" });
    if (status !== 0) throw new DevError(`${program} ${args.join(" ")} failed: ${stderr}`);
  }
  const [stripped, symbols] = [readFileSync(binary), readFileSync(debug)];
  if (hasSymbolTable(stripped) || !hasSymbolTable(symbols)) throw new DevError(`the split of ${binary} went wrong`);
  if (elfBuildId(stripped) !== elfBuildId(symbols)) throw new DevError(`${debug} has another build id than ${binary}`);
  console.log(`symbols: ${binary} stripped, its symbols in ${debug} (build id ${elfBuildId(symbols) ?? "none"})`);
}

if (process.argv[1]?.endsWith("scripts/symbols.ts")) {
  const [command, target] = process.argv.slice(2);
  try {
    if (command !== "split") throw new DevError("usage: node scripts/symbols.ts split <linux target>");
    split(join(import.meta.dirname, ".."), target);
  } catch (error) {
    if (!(error instanceof DevError)) throw error;
    console.error(`symbols: ${error.message}`);
    process.exit(1);
  }
}
