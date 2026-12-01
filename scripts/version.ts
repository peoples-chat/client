// SPDX-License-Identifier: AGPL-3.0-only
// The app's version. package.json is the source; this script writes it, and every copy of it.
//   bun run version                  prints the version, and fails when a copy differs
//   bun run version 0.2.0            sets it everywhere
//   bun run version --check v0.2.0   fails unless the version is 0.2.0 everywhere (a release tag, in CI)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Each pattern matches once and captures what stands before and after the version.
const files = {
  "package.json": /^( {2}"version": ")([^"]*)(")/m,
  "src-tauri/tauri.conf.json": /^( {2}"version": ")([^"]*)(")/m,
  "src-tauri/Cargo.toml": /^(\[package\]\n(?:(?!\[).*\n)*?version = ")([^"]*)(")/m,
  "src-tauri/Cargo.lock": /^(\[\[package\]\]\nname = "peoples-chat"\nversion = ")([^"]*)(")/m,
} as const;

type File = keyof typeof files;
const names = Object.keys(files) as File[];

// Three plain numbers: the Windows installer, the App Store and Android all refuse anything else.
export const isVersion = (text: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(text);

function match(root: string, file: File) {
  const text = readFileSync(join(root, file), "utf8");
  const found = files[file].exec(text);
  if (!found) throw new Error(`no version in ${file}`);
  return { text, version: found[2] as string };
}

/** The version in every file that has it. */
export function readVersions(root: string): Record<File, string> {
  return Object.fromEntries(names.map((file) => [file, match(root, file).version])) as Record<File, string>;
}

/** The version in package.json. Throws when a copy differs. */
export function readVersion(root: string): string {
  const versions = readVersions(root);
  const version = versions["package.json"];
  const wrong = names.filter((file) => versions[file] !== version);
  if (wrong.length > 0) {
    throw new Error(`package.json has ${version}, but ${wrong.map((file) => `${file} has ${versions[file]}`).join(", ")}`);
  }
  return version;
}

export function writeVersion(root: string, version: string) {
  if (!isVersion(version)) throw new Error(`${version} is not a version such as 1.2.3`);
  // Find every place first, so that a missing one changes nothing.
  const texts = names.map((file) => [file, match(root, file).text] as const);
  for (const [file, text] of texts) {
    writeFileSync(join(root, file), text.replace(files[file], (_, before, __, after) => before + version + after));
  }
}

/** Throws unless `tag` is `v` and the version of every file. */
export function checkTag(root: string, tag: string) {
  const version = readVersion(root);
  if (tag !== `v${version}`) throw new Error(`the tag is ${tag}, but the version is ${version}`);
}

export function main(root: string, args: string[]): string {
  const [first, second] = args;
  if (args.length > (first === "--check" ? 2 : 1)) throw new Error("usage: bun run version [X.Y.Z | --check vX.Y.Z]");
  if (first === "--check") checkTag(root, second ?? "");
  else if (first !== undefined) writeVersion(root, first);
  return readVersion(root);
}

if (process.argv[1]?.endsWith("version.ts")) {
  try {
    console.log(main(join(import.meta.dirname, ".."), process.argv.slice(2)));
  } catch (error) {
    console.error(`version: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
