// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// What the project files promise to the platforms.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));

it("is peoples.chat, chat.peoples.app, 0.1.0 everywhere", () => {
  expect([conf.productName, conf.identifier, conf.version]).toEqual(["peoples.chat", "chat.peoples.app", "0.1.0"]);
  expect(JSON.parse(read("package.json")).version).toBe("0.1.0");
  expect(read("src-tauri/Cargo.toml")).toMatch(/^version = "0\.1\.0"$/m);
});

it("has the minimum systems of White Noise iOS and of MDK", () => {
  expect(conf.bundle.iOS.minimumSystemVersion).toBe("18.0");
  expect(conf.bundle.android.minSdkVersion).toBe(26);
});

it("has its launcher icons, made from design/assets", () => {
  const source = JSON.parse(read("src-tauri/app-icon.json"));
  expect(source.android_fg).toBe("../design/assets/app-icon-android-foreground.svg");
  expect(read(`src-tauri/${source.android_bg}`)).toContain('fill="#3A6647"');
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
  expect(read("src-tauri/Cargo.toml")).toContain('git = "https://github.com/marmot-protocol/mdk", tag = "v0.19.0"');
  expect(read("rust-toolchain.toml")).toContain('channel = "1.97.1"');
});

it("has every script that scripts/verify.sh calls", () => {
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts);
  const called = [...read("scripts/verify.sh").matchAll(/bun run ([a-z:]+)/g)].map((match) => match[1]);
  expect(called.length).toBeGreaterThan(0);
  expect(scripts).toEqual(expect.arrayContaining([...called, "verify", "verify:quick"]));
});
