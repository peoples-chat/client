// SPDX-License-Identifier: AGPL-3.0-only
// `bun run icons`: makes every launcher icon in src-tauri/icons from design/assets/.
// - desktop and the Android legacy icons: the rounded app-icon.svg
// - Android adaptive: app-icon-android-foreground.svg on #3A6647
// - iOS: app-icon-square.svg (iOS rounds the corners itself)
// When the generated iOS or Android project exists (src-tauri/gen, not committed), its icons are replaced as well, so run
// this after `bunx tauri ios init` or `bunx tauri android init`.
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const icons = join(root, "src-tauri", "icons");

function tauriIcon(...args: string[]) {
  const run = Bun.spawnSync(["bunx", "tauri", "icon", ...args], { cwd: root, stdout: "ignore", stderr: "inherit" });
  if (!run.success) process.exit(run.exitCode);
}

const work = mkdtempSync(join(tmpdir(), "peoples-chat-icons-"));
try {
  tauriIcon("src-tauri/app-icon.json", "--output", join(work, "all"));
  tauriIcon("design/assets/app-icon-square.svg", "--ios-color", "#3A6647", "--output", join(work, "square"));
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
