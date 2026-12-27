// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// What the project files promise to the platforms.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { identifier, merge } from "../scripts/tauri-config";

const read = (path: string) => readFileSync(path, "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));

it("is peoples.chat: dk.alexandra.peoples.chat on every platform", () => {
  expect([conf.productName, conf.identifier]).toEqual(["peoples.chat", "dk.alexandra.peoples.chat"]);
  // One source of truth (#1041): no platform file sets an id of its own over tauri.conf.json.
  for (const platform of ["android", "ios", "linux", "macos", "windows"] as const) {
    const own = `src-tauri/tauri.${platform}.conf.json`;
    if (existsSync(own)) expect(JSON.parse(read(own)), own).not.toHaveProperty("identifier");
    expect(identifier(process.cwd(), platform)).toBe("dk.alexandra.peoples.chat");
  }
});

it("reads a platform file as Tauri merges it: objects merge, null removes, the rest replaces", () => {
  expect(merge({ a: { b: 1, c: 2 }, d: [1], e: 3 }, { a: { b: null, f: 4 }, d: [2], e: { g: 5 } })).toEqual({ a: { c: 2, f: 4 }, d: [2], e: { g: 5 } });
});

it("has the minimum systems of White Noise iOS and of MDK", () => {
  expect(conf.bundle.iOS.minimumSystemVersion).toBe("18.0");
  expect(conf.bundle.android.minSdkVersion).toBe(26);
});

it("lets the web view have files dropped on it: Tauri's own drop handler would take them first", () => {
  // A drop on a conversation attaches the files (src/features/conversation/attach/useAttachments.tsx).
  expect(conf.app.windows.map((window: { label: string; dragDropEnabled?: boolean }) => [window.label, window.dragDropEnabled])).toEqual([
    ["main", false],
  ]);
});

it("has its launcher icons, made from design/assets", () => {
  const source = JSON.parse(read("src-tauri/app-icon.json"));
  expect(source.android_fg).toBe("../design/assets/app-icon-android-foreground.svg");
  expect(read(`src-tauri/${source.android_bg}`)).toContain('fill="#cd3436"');
  const icons = [
    ...conf.bundle.icon,
    "icons/ios/AppIcon-512@2x.png",
    "icons/android/mipmap-anydpi-v26/ic_launcher.xml",
    "icons/android/mipmap-xxxhdpi/ic_launcher_foreground.png",
    "icons/android/mipmap-xxxhdpi/ic_launcher_background.png",
  ];
  expect(icons.filter((icon) => !existsSync(`src-tauri/${icon}`))).toEqual([]);
});

it("links the MDK release and its Rust channel", () => {
  expect(read("src-tauri/Cargo.toml")).toContain('git = "https://github.com/marmot-protocol/mdk", tag = "v0.24.0"');
  // Every MDK crate on the one tag: the store's migrations go one way, so no process may open it with another.
  const pins = read("src-tauri/Cargo.toml").match(/marmot-protocol\/mdk", tag = "v[\d.]+"/g) ?? [];
  expect(pins.length).toBeGreaterThanOrEqual(7);
  expect(pins.filter((pin) => !pin.endsWith('"v0.24.0"'))).toEqual([]);
  expect(read("rust-toolchain.toml")).toContain('channel = "1.100.1"');
});

it("has every script that scripts/verify.sh calls", () => {
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts);
  const called = [...read("scripts/verify.sh").matchAll(/; +\w+ run ([a-z:]+)/g)].map((match) => match[1]);
  expect(called.length).toBeGreaterThan(0);
  expect(scripts).toEqual(expect.arrayContaining([...called, "verify", "verify:quick"]));
});
