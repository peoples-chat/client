// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/Config/Info.plist (NSMicrophoneUsageDescription, ITSAppUsesNonExemptEncryption).
// What src-tauri/Info.macos.plist adds to the packaged macOS app, and that `npm run build:macos` checks the app has it (#937).
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AD_HOC, MACOS_ENTITLEMENTS, MACOS_INFO_PLIST, missingBundleKeys } from "../scripts/build";
import { languageNames } from "./i18n/language";

const read = (path: string) => readFileSync(path, "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));

type Plist = string | boolean | Plist[] | { [key: string]: Plist };

function plistValue(element: Element): Plist {
  switch (element.tagName) {
    case "dict": {
      const entries: [string, Plist][] = [];
      for (let i = 0; i < element.children.length; i += 2) {
        entries.push([element.children[i]!.textContent!, plistValue(element.children[i + 1]!)]);
      }
      return Object.fromEntries(entries);
    }
    case "array":
      return [...element.children].map(plistValue);
    case "true":
      return true;
    case "false":
      return false;
    default:
      return element.textContent ?? "";
  }
}

const document = new DOMParser().parseFromString(read(MACOS_INFO_PLIST), "application/xml");
const info = plistValue(document.documentElement.firstElementChild!) as { [key: string]: Plist };

describe("the macOS Info.plist", () => {
  it("is well-formed, and the file Tauri's macOS bundler merges", () => {
    expect(document.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(document.documentElement.tagName).toBe("plist");
    expect(`src-tauri/${conf.bundle.macOS.infoPlist}`).toBe(MACOS_INFO_PLIST);
  });

  it("reaches no iOS build: Tauri merges src-tauri/Info.plist and Info.ios.plist there, over the iOS texts", () => {
    expect(existsSync("src-tauri/Info.plist")).toBe(false);
    expect(existsSync("src-tauri/Info.ios.plist")).toBe(false);
    expect(conf.bundle.iOS.infoPlist).toBeUndefined();
  });

  it("says why the app asks for the microphone, in White Noise's words with our name, and for calls", () => {
    // whitenoise-mac: "White Noise needs microphone access to record voice messages and to dictate messages on this Mac."
    // There is no dictation here, so that part is left out (.factory/pr.md, Differences); calls are not White Noise's.
    expect(info.NSMicrophoneUsageDescription).toBe("peoples.chat needs microphone access to record voice messages and for calls on this Mac.");
  });

  it("says why the app asks for the camera: video calls (#998)", () => {
    expect(info.NSCameraUsageDescription).toBe("peoples.chat needs camera access to show you in video calls on this Mac.");
  });

  it("declares no non-exempt encryption, as whitenoise-mac does", () => {
    expect(info.ITSAppUsesNonExemptEncryption).toBe(false);
  });

  it("names the app's languages, so the web view reports the system's (#1039)", () => {
    expect(info.CFBundleLocalizations).toEqual(Object.keys(languageNames));
  });

  it("asks for Bluetooth for the radio, in the iPhone's words (#1045)", () => {
    const iphone = /NSBluetoothAlwaysUsageDescription: (.+)/.exec(read("src-tauri/gen/apple/project.yml"))?.[1];
    expect(info.NSBluetoothAlwaysUsageDescription).toContain("MeshCore radio");
    expect(info.NSBluetoothAlwaysUsageDescription).toBe(iphone);
  });

  it("adds only those keys, and asks for nothing the Mac app does not use", () => {
    expect(Object.keys(info).sort()).toEqual([
      "CFBundleLocalizations",
      "ITSAppUsesNonExemptEncryption",
      "NSBluetoothAlwaysUsageDescription",
      "NSCameraUsageDescription",
      "NSMicrophoneUsageDescription",
    ]);
    expect(JSON.stringify(info)).not.toMatch(/white ?noise|dev\.ipf/i);
  });
});

describe("npm run build:macos", () => {
  it("fails when the packaged app lacks a key of src-tauri/Info.macos.plist, or has another value", () => {
    const packaged: Record<string, Plist> = { CFBundleIdentifier: conf.identifier, ...info };
    expect(missingBundleKeys(packaged, info)).toEqual([]);
    const { NSMicrophoneUsageDescription: _, ...withoutMicrophone } = packaged;
    expect(missingBundleKeys(withoutMicrophone, info)).toEqual(["NSMicrophoneUsageDescription"]);
    expect(missingBundleKeys({ ...packaged, ITSAppUsesNonExemptEncryption: true }, info)).toEqual(["ITSAppUsesNonExemptEncryption"]);
  });

  it("checks the built app's Contents/Info.plist with that", () => {
    const script = read("scripts/build.ts");
    expect(script).toMatch(/missingBundleKeys\(plistJson\(system\.root, join\(app, "Contents\/Info\.plist"\)\), plistJson\(system\.root, MACOS_INFO_PLIST\)\)/);
  });
});

describe("the Mac App Store build's entitlements", () => {
  const store = new DOMParser().parseFromString(read("src-tauri/entitlements.plist"), "application/xml");
  const granted = plistValue(store.documentElement.firstElementChild!) as { [key: string]: Plist };

  it("let the sandboxed app reach a radio over USB and over Bluetooth (#1045) and the camera for video calls (#998), each with its line in the release notes", () => {
    expect(store.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(granted["com.apple.security.device.serial"]).toBe(true);
    expect(granted["com.apple.security.device.bluetooth"]).toBe(true);
    expect(granted["com.apple.security.device.camera"]).toBe(true);
    const notes = read("docs/release/README.md");
    for (const key of Object.keys(granted).filter((key) => key.startsWith("com.apple.security.device."))) {
      expect(notes).toContain(`| \`${key}\` |`);
    }
  });

  it("are signed with the application and team identifiers of the profile, which TestFlight wants (ITMS-90886, 0.1.7)", () => {
    // The file has neither: the release job takes them from the provisioning profile it embeds, and checks the signature.
    expect(granted["com.apple.application-identifier"]).toBeUndefined();
    const workflow = read(".github/workflows/build.yml");
    expect(workflow).toContain(`PlistBuddy -c "Add :com.apple.application-identifier string $app_id" "$entitlements"`);
    expect(workflow).toContain(`PlistBuddy -c "Add :com.apple.developer.team-identifier string $team_id" "$entitlements"`);
    expect(workflow).toContain(`--entitlements "$entitlements" "$app"`);
    expect(workflow).toContain(`grep -q "<string>$app_id</string>"`);
  });
});

const entitlementsDocument = new DOMParser().parseFromString(read(MACOS_ENTITLEMENTS), "application/xml");
const entitlements = plistValue(entitlementsDocument.documentElement.firstElementChild!) as { [key: string]: Plist };

describe("the ad-hoc macOS build's entitlements", () => {
  it("are well-formed, and the file the ad-hoc build signs with, from src-tauri/ where Tauri looks", () => {
    expect(entitlementsDocument.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(`src-tauri/${AD_HOC.bundle.macOS.entitlements}`).toBe(MACOS_ENTITLEMENTS);
  });

  it("give the hardened runtime's app the microphone, as whitenoise-mac's entitlements do, and the camera of video calls (#998)", () => {
    // The hardened runtime (Tauri's default) stays on: neither the build nor tauri.conf.json turns it off.
    expect(AD_HOC.bundle.macOS).not.toHaveProperty("hardenedRuntime");
    expect(conf.bundle.macOS.hardenedRuntime).toBeUndefined();
    expect(entitlements).toEqual({ "com.apple.security.device.audio-input": true, "com.apple.security.device.camera": true });
  });

  it("are checked in the signed app: build:macos fails when they are missing", () => {
    expect(missingBundleKeys({}, entitlements)).toEqual(["com.apple.security.device.audio-input", "com.apple.security.device.camera"]);
    expect(missingBundleKeys({ ...entitlements }, entitlements)).toEqual([]);
    const script = read("scripts/build.ts");
    expect(script).toMatch(/codesign", args: \["-d", "--entitlements", "-", "--xml", app\]/);
    expect(script).toMatch(/missingBundleKeys\(signed\.trim\(\) \? plistJsonOf\(system\.root, signed\) : \{\}, plistJson\(system\.root, MACOS_ENTITLEMENTS\)\)/);
    expect(script).toMatch(/if \(lacking\.length > 0\) throw new DevError/);
  });
});
