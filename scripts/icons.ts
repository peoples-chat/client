// SPDX-License-Identifier: AGPL-3.0-only
// `npm run icons`: makes every launcher icon in src-tauri/icons from design/assets/.
// - desktop and the Android legacy icons: the rounded app-icon.svg
// - below 80 pixels: app-icon-small.svg and app-icon-square-small.svg, without the fold and the shadow
// - Android adaptive: app-icon-android-foreground.svg on #cd3436
// - iOS: app-icon-square.svg (iOS rounds the corners itself)
// The icons of the iOS and Android projects (src-tauri/gen) are replaced as well, so run this after `tauri ios init`.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const icons = join(root, "src-tauri", "icons");

function tauriIcon(...args: string[]) {
  const cli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
  const { status, error } = spawnSync(process.execPath, [cli, "icon", ...args], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

/** The width of a PNG, from its header. */
const widthOf = (png: Buffer) => png.readUInt32BE(16);
const isSmall = (width: number) => width < 80;

/** Puts the small pictures of an .ico in place of those of another with the same sizes. */
function mixIco(large: Buffer, small: Buffer): Buffer {
  const entries = (ico: Buffer) =>
    Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
      const head = Buffer.from(ico.subarray(6 + i * 16, 22 + i * 16));
      const from = head.readUInt32LE(12);
      return { head, width: head[0] || 256, data: ico.subarray(from, from + head.readUInt32LE(8)) };
    });
  const others = entries(small);
  const chosen = entries(large).map((entry) => (isSmall(entry.width) ? (others.find(({ width }) => width === entry.width) ?? entry) : entry));
  let at = 6 + chosen.length * 16;
  for (const { head, data } of chosen) {
    head.writeUInt32LE(data.length, 8);
    head.writeUInt32LE(at, 12);
    at += data.length;
  }
  return Buffer.concat([large.subarray(0, 6), ...chosen.map(({ head }) => head), ...chosen.map(({ data }) => data)]);
}

/** The same for an .icns, whose pictures are told apart by a name of four letters: these are 16, 32 and 64 pixels wide. */
function mixIcns(large: Buffer, small: Buffer): Buffer {
  const chunks = (icns: Buffer) => {
    const out: { name: string; data: Buffer }[] = [];
    for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) {
      out.push({ name: icns.toString("latin1", at, at + 4), data: icns.subarray(at, at + icns.readUInt32BE(at + 4)) });
    }
    return out;
  };
  const smallNames = ["is32", "s8mk", "il32", "l8mk", "ic04", "ic05", "icp4", "icp5", "icp6", "ic11", "ic12"];
  const others = chunks(small);
  const body = Buffer.concat(
    chunks(large).map(({ name, data }) => (smallNames.includes(name) ? (others.find((other) => other.name === name)?.data ?? data) : data)),
  );
  const head = Buffer.from(large.subarray(0, 8));
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

/** Takes the icons below 80 pixels from `small`, which has the same files as `large`. The parts of an adaptive icon stay. */
function useSmall(large: string, small: string) {
  for (const entry of readdirSync(large, { recursive: true, withFileTypes: true })) {
    const file = join(entry.parentPath, entry.name);
    const other = join(small, file.slice(large.length));
    if (!entry.isFile() || !existsSync(other) || /_(fore|back)ground/.test(entry.name)) continue;
    const [mine, its] = [readFileSync(file), readFileSync(other)];
    if (entry.name.endsWith(".ico")) writeFileSync(file, mixIco(mine, its));
    else if (entry.name.endsWith(".icns")) writeFileSync(file, mixIcns(mine, its));
    else if (entry.name.endsWith(".png") && isSmall(widthOf(mine))) writeFileSync(file, its);
  }
}

const work = mkdtempSync(join(tmpdir(), "peoples-chat-icons-"));
try {
  tauriIcon("src-tauri/app-icon.json", "--output", join(work, "all"));
  tauriIcon("design/assets/app-icon-square.svg", "--ios-color", "#cd3436", "--output", join(work, "square"));
  tauriIcon("design/assets/app-icon-small.svg", "--output", join(work, "all-small"));
  tauriIcon("design/assets/app-icon-square-small.svg", "--ios-color", "#cd3436", "--output", join(work, "square-small"));
  useSmall(join(work, "all"), join(work, "all-small"));
  useSmall(join(work, "square"), join(work, "square-small"));
  cpSync(join(work, "all"), icons, { recursive: true });
  cpSync(join(work, "square", "ios"), join(icons, "ios"), { recursive: true });
  // Android 8 and later (our minimum) use the adaptive icons; Tauri writes only the plain one.
  const adaptive = join(icons, "android", "mipmap-anydpi-v26");
  cpSync(join(adaptive, "ic_launcher.xml"), join(adaptive, "ic_launcher_round.xml"));
} finally {
  rmSync(work, { recursive: true, force: true });
}

const projects = [
  [join(icons, "ios"), join(root, "src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset")],
  [join(icons, "android"), join(root, "src-tauri/gen/android/app/src/main/res")],
] as const;
for (const [from, to] of projects) {
  if (existsSync(to)) cpSync(from, to, { recursive: true });
}
console.log("icons: written to src-tauri/icons");
