// SPDX-License-Identifier: AGPL-3.0-only
// What the native halves of the phone plugin (plugins/phone) promise, and which links open the app. Checked as text, so it
// runs without Xcode and Gradle.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const kotlin = read("plugins/phone/android/src/main/java/chat/peoples/phone/PhonePlugin.kt");
const swift = read("plugins/phone/ios/Sources/PhonePlugin.swift");
const cover = read("plugins/phone/ios/Sources/PrivacyCover.swift");
const rust = read("plugins/phone/src/lib.rs");

describe("both", () => {
  it("answer the commands Rust calls, and no others", () => {
    const called = [...new Set([...rust.matchAll(/\.call\(\s*"(\w+)"/g)].map(([, name]) => name))].sort();
    // Android only: iOS asks for the microphone by itself when a call opens it, and Rust answers Unsupported there (#1050).
    const androidOnly: (string | undefined)[] = ["askMicrophone"];
    expect(rust).toMatch(/pub async fn ask_microphone[^}]*cfg!\(target_os = "ios"\) \{\s*return Err\(Error::Unsupported\);/);
    expect(called).toEqual([
      "askMicrophone",
      "authenticate",
      "cameraAccess",
      "capability",
      "copySecret",
      "listen",
      "openSettings",
      "releaseCover",
      "setAppearance",
      "setPrivacy",
    ]);
    const onAndroid = [...kotlin.matchAll(/@Command\s+fun (\w+)/g)].map(([, name]) => name).sort();
    const onIos = [...swift.matchAll(/@objc func (\w+)\(_ invoke/g)].map(([, name]) => name).sort();
    expect(onAndroid).toEqual(called);
    expect(onIos).toEqual(called.filter((name) => !androidOnly.includes(name)));
  });

  it("keep a copied secret on this phone, and only for the seconds Rust gives (#976)", () => {
    // iOS: the system lets it expire and keeps it off Universal Clipboard.
    expect(swift).toMatch(/\.expirationDate: Date\(\)\.addingTimeInterval\(args\.seconds\)/);
    expect(swift).toContain(".localOnly: true");
    // Android: marked sensitive, a later copy replaces the pending clear, and only the copy itself is cleared.
    expect(kotlin).toContain('"android.content.extra.IS_SENSITIVE"');
    expect(kotlin).toContain("clipboardTimer.removeCallbacksAndMessages(null)");
    expect(kotlin).toContain("postDelayed({ clearIfUnchanged(clipboard) }, args.seconds * 1000)");
    expect(kotlin).toContain("MessageDigest.isEqual(digest(text), expected)");
    expect(rust).toMatch(/copy_secret\(&self, text: String, seconds: u64\)/);
  });

  it("tell the page of every phase, with the time it happened and the cover it began", () => {
    for (const phase of ["active", "inactive", "background"]) {
      expect(kotlin).toContain(`changed("${phase}")`);
      expect(cover).toContain(`onChange?("${phase}", number)`);
    }
    for (const key of ["phase", "atMs", "cover"]) {
      expect(kotlin).toContain(`put("${key}"`);
      expect(swift).toContain(`"${key}":`);
    }
  });

  it("cover before they tell the page", () => {
    for (const phase of ["inactive", "background"]) {
      expect(kotlin).toMatch(new RegExp(`leave\\(\\)\\s+changed\\("${phase}"\\)`));
      expect(cover).toMatch(new RegExp(`leave\\(\\)\\s+onChange\\?\\("${phase}"`));
    }
  });

  it("log nothing, and drop the text of the system's errors", () => {
    expect(kotlin).not.toMatch(/Log\.|Logger|println/);
    expect(swift + cover).not.toMatch(/print\(|NSLog|os_log|Logger|localizedDescription/);
  });

  it("are out of the page's reach", () => {
    expect(read("plugins/phone/build.rs")).toContain("const COMMANDS: &[&str] = &[];");
    expect(read("src-tauri/capabilities/main.json")).not.toContain("phone");
  });

  it("take the owner's biometrics or passcode, as White Noise does", () => {
    expect(swift.match(/\.deviceOwnerAuthentication\b/g)).toHaveLength(2);
    expect(swift).not.toContain("WithBiometrics");
    expect(kotlin).toContain("Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL");
  });
});

describe("on iOS", () => {
  it("leave the app's delegate alone, and the page's window key", () => {
    expect(swift + cover).not.toMatch(/\.delegate\b|makeKey/);
  });

  it("cover above alerts, also while the screen is recorded", () => {
    expect(cover).toContain("windowLevel = .alert + 2");
    expect(cover).toContain("UITraitSceneCaptureState.self");
    expect(cover).toContain("(hideContent && (!active || captured)) || (lock && (!active || held))");
  });
});

describe("on Android", () => {
  it("keep the window out of pictures and recordings while content is hidden, locked, or away under a lock", () => {
    expect(kotlin).toMatch(/if \(privacy\.hideContent \|\| privacy\.locked \|\| away\) \{\s+activity\.window\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/);
  });

  it("add no permission and no component", () => {
    expect(read("plugins/phone/android/src/main/AndroidManifest.xml")).toMatch(/<manifest \/>/);
  });
});

describe("the links that open the app", () => {
  const schemes = ["peopleschat", "marmot", "nostr"];

  it("are the decided schemes on both, and the web address on Android", () => {
    const manifest = new DOMParser().parseFromString(read("src-tauri/gen/android/app/src/main/AndroidManifest.xml"), "application/xml");
    // A share's `data` names a type, not a link.
    const linkData = [...manifest.getElementsByTagName("data")].filter((element) => !element.hasAttribute("android:mimeType"));
    const data = linkData.map((element) =>
      ["scheme", "host", "pathPrefix"].map((name) => element.getAttribute(`android:${name}`)).filter(Boolean).join(" "),
    );
    expect(data).toEqual([...schemes, "https on.peoples.chat /npub1", "https on.peoples.chat /nprofile1"]);
    const plist = new DOMParser().parseFromString(read("src-tauri/gen/apple/peoples-chat_iOS/Info.plist"), "application/xml");
    const key = [...plist.getElementsByTagName("key")].find(({ textContent }) => textContent === "CFBundleURLSchemes");
    expect([...(key?.nextElementSibling?.children ?? [])].map(({ textContent }) => textContent)).toEqual(schemes);
  });

  it("are kept for the page from before the setup on", () => {
    const lib = read("src-tauri/src/lib.rs");
    expect(lib.indexOf("OpenedLink::default()")).toBeGreaterThan(0);
    expect(lib.indexOf("OpenedLink::default()")).toBeLessThan(lib.indexOf(".setup("));
    expect(lib).toContain("tauri::RunEvent::Opened { urls }");
  });
});
