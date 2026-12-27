// SPDX-License-Identifier: AGPL-3.0-only
// The app's version. package.json is the source; this script writes it, and every copy of it, the iOS project's included.
//   npm run version                     prints the version, and fails when a copy differs
//   npm run version -- 0.2.0            sets it everywhere
//   npm run version -- --check v0.2.0   fails unless the version is 0.2.0 everywhere (a release tag, in CI)
//   npm run version -- --release-only main   prints true when HEAD changes nothing since main but a release would
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Each pattern matches once and captures what stands before and after the version. npm writes it twice in its lock file.
const files = {
  "package.json": [/^( {2}"version": ")([^"]*)(")/m],
  "package-lock.json": [/^( {2}"version": ")([^"]*)(")/m, /^( {4}"": \{\n {6}"name": "peoples-chat",\n {6}"version": ")([^"]*)(")/m],
  "src-tauri/tauri.conf.json": [/^( {2}"version": ")([^"]*)(")/m],
  "src-tauri/Cargo.toml": [/^(\[package\]\n(?:(?!\[).*\n)*?version = ")([^"]*)(")/m],
  "src-tauri/Cargo.lock": [/^(\[\[package\]\]\nname = "peoples-chat"\nversion = ")([^"]*)(")/m],
  // The committed iOS project: Tauri generates it once from project.yml, and each Info.plist carries the version twice.
  "src-tauri/gen/apple/project.yml": [/^( {8}CFBundleShortVersionString: )(\S+)()$/m, /^( {8}CFBundleVersion: ")([^"]*)(")/m],
  // The project of a build with push (#1092) has the app's first, then the notification extension's, which follows its
  // principal class: the App Store refuses an extension whose version differs from its app's.
  "src-tauri/gen/apple/project.push.yml": [
    /^( {8}CFBundleShortVersionString: )(\S+)()$/m,
    /^( {8}CFBundleVersion: ")([^"]*)(")/m,
    /^( {10}NSExtensionPrincipalClass: .*\n {8}CFBundleShortVersionString: )(\S+)()$/m,
    /^( {10}NSExtensionPrincipalClass: .*\n {8}CFBundleShortVersionString: \S+\n {8}CFBundleVersion: ")([^"]*)(")/m,
  ],
  "src-tauri/gen/apple/peoples-chat_iOS/Info.plist": [
    /(<key>CFBundleShortVersionString<\/key>\n\t<string>)([^<]*)(<\/string>)/,
    /(<key>CFBundleVersion<\/key>\n\t<string>)([^<]*)(<\/string>)/,
  ],
  "src-tauri/gen/apple/NotificationService/Info.plist": [
    /(<key>CFBundleShortVersionString<\/key>\n\t<string>)([^<]*)(<\/string>)/,
    /(<key>CFBundleVersion<\/key>\n\t<string>)([^<]*)(<\/string>)/,
  ],
} as const;

type File = keyof typeof files;
const names = Object.keys(files) as File[];

// Three plain numbers: the Windows installer, the App Store and Android all refuse anything else.
export const isVersion = (text: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(text);

function match(root: string, file: File) {
  const text = readFileSync(join(root, file), "utf8");
  const found = files[file].map((pattern) => pattern.exec(text)?.[2]);
  if (found.includes(undefined)) throw new Error(`no version in ${file}`);
  return { text, version: [...new Set(found)].join(" and ") };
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

const replace = (file: File, text: string, version: string) =>
  files[file].reduce((now: string, pattern) => now.replace(pattern, (_, before, __, after) => before + version + after), text);

export function writeVersion(root: string, version: string) {
  if (!isVersion(version)) throw new Error(`${version} is not a version such as 1.2.3`);
  // Find every place first, so that a missing one changes nothing.
  const texts = names.map((file) => [file, match(root, file).text] as const);
  for (const [file, text] of texts) writeFileSync(join(root, file), replace(file, text, version));
}

/** A changed file: its text before and after, undefined where it is not there. */
export interface Change {
  file: string;
  before?: string;
  after?: string;
}

// What a release writes besides the version: its notes, and the changelog, which is a root document like README.md.
const releaseText = /^[^/]+\.md$|^RELEASE_NOTES\.txt$/;

/**
 * True when the changes are a release and nothing else: the version files exactly as `npm run version` writes them, the
 * release notes and root documents. A dependency changed beside the version in package.json or Cargo.lock is not.
 * Verify then runs only the type checks and unit tests, which hold every copy of the version to package.json (Brian, 2026-12-27).
 */
export function isReleaseOnly(changes: Change[]): boolean {
  return (
    changes.length > 0 &&
    changes.every(({ file, before, after }) => {
      if (releaseText.test(file)) return true;
      if (!(file in files) || before === undefined || after === undefined) return false;
      const version = files[file as File][0].exec(after)?.[2];
      return version !== undefined && isVersion(version) && replace(file as File, before, version) === after;
    })
  );
}

/** What HEAD changes since `base`, in git: the text of the version files, and only the names of the others. */
export function changesSince(root: string, base: string): Change[] {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const show = (revision: string, file: string) => {
    try {
      return execFileSync("git", ["show", `${revision}:${file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };
  return git("diff", "--name-only", "--no-renames", "-z", base, "HEAD")
    .split("\0")
    .filter(Boolean)
    .map((file) => (file in files ? { file, before: show(base, file), after: show("HEAD", file) } : { file }));
}

/** Throws unless `tag` is `v` and the version of every file. */
export function checkTag(root: string, tag: string) {
  const version = readVersion(root);
  if (tag !== `v${version}`) throw new Error(`the tag is ${tag}, but the version is ${version}`);
}

export function main(root: string, args: string[]): string {
  const [first, second] = args;
  const flag = first === "--check" || first === "--release-only";
  if (args.length > (flag ? 2 : 1) || (first === "--release-only" && !second)) {
    throw new Error("usage: npm run version -- [X.Y.Z | --check vX.Y.Z | --release-only BASE]");
  }
  if (first === "--release-only") return String(isReleaseOnly(changesSince(root, second ?? "")));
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
