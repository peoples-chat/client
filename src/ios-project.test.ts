// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/scripts/check-privacy-release-config.py (the purpose-string check); the rest is ours.
// What the committed iOS project (src-tauri/gen/apple) promises. It is checked as text, so it runs without Xcode; the
// project of a build with push (#1092) is generated with XcodeGen, on a Mac that has it.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  hasNotificationExtension,
  iosBuildWithPush,
  iosProjectProblem,
  PUSH_IOS_CONFIG,
  PUSH_TEMPLATE,
  XCODE_PROJECT,
} from "../scripts/ios-push";
import { signProject } from "../scripts/ios-signing";
import { webHost } from "./features/lock/links";
import { identifier } from "../scripts/tauri-config";

const apple = "src-tauri/gen/apple";
const read = (path: string) => readFileSync(path, "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const id = identifier(process.cwd(), "ios");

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

function plist(path: string) {
  const root = new DOMParser().parseFromString(read(path), "application/xml").documentElement;
  return plistValue(root.firstElementChild!) as { [key: string]: Plist };
}

/** The settings of an xcconfig file. `//` starts a comment. */
function xcconfig(path: string) {
  const lines = read(path).split("\n").map((line) => line.replace(/\/\/.*/, "").trim());
  return new Map(lines.filter((line) => line.includes("=")).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()] as const;
  }));
}

type Pbx = string | Pbx[] | { [key: string]: Pbx };
interface PbxObject {
  [key: string]: Pbx | undefined;
  isa: string;
  path?: string;
  sourceTree?: string;
  children?: string[];
}

/** The objects of an Xcode project (an OpenStep property list), by their id. */
function pbxObjects(text: string) {
  const pattern = /\/\*.*?\*\/|"((?:\\.|[^"\\])*)"|([{}()=;,])|([^\s{}()=;,"]+)/gs;
  const tokens = [...text.replace(/^\/\/.*\n/, "").matchAll(pattern)].filter(([token]) => !token.startsWith("/*"));
  let at = 0;
  const is = (mark: string) => tokens[at]?.[2] === mark;
  const take = (mark: string) => {
    if (!is(mark)) throw new Error(`project.pbxproj: expected ${mark}, found ${tokens[at]?.[0]}`);
    at += 1;
  };
  const string = () => {
    const [token, quoted, mark, plain] = tokens[at] ?? [];
    if (token === undefined || mark !== undefined) throw new Error(`project.pbxproj: expected text, found ${token}`);
    at += 1;
    return plain ?? quoted!.replace(/\\(.)/gs, (_, char: string) => (char === "n" ? "\n" : char));
  };
  const value = (): Pbx => {
    if (is("{")) {
      const entries: [string, Pbx][] = [];
      take("{");
      while (!is("}")) {
        const key = string();
        take("=");
        entries.push([key, value()]);
        take(";");
      }
      take("}");
      return Object.fromEntries(entries);
    }
    if (is("(")) {
      const items: Pbx[] = [];
      take("(");
      while (!is(")")) {
        items.push(value());
        take(",");
      }
      take(")");
      return items;
    }
    return string();
  };
  return (value() as { objects: { [id: string]: PbxObject } }).objects;
}

/** What the tests read of an Xcode project. */
function xcodeProject(text: string) {
  const objects = pbxObjects(text);
  const all = (isa: string) => Object.entries(objects).filter(([, object]) => object.isa === isa);

  /** An object's path from src-tauri/gen/apple, through its groups. */
  function groupPath(id: string): string {
    const object = objects[id]!;
    const own = object.path ? [object.path] : [];
    if (object.sourceTree === "SOURCE_ROOT") return own.join("/");
    if (object.sourceTree !== "<group>") throw new Error(`${object.path} is not in the project's folder`);
    const parent = all("PBXGroup").find(([, group]) => group.children!.includes(id));
    if (!parent && object.isa !== "PBXGroup") throw new Error(`${object.path} is in no group`);
    return [...(parent ? [groupPath(parent[0])] : []), ...own].filter(Boolean).join("/");
  }

  /** A target, by its name. */
  function nativeTarget(name: string) {
    const found = all("PBXNativeTarget").find(([, object]) => object.name === name);
    if (!found) throw new Error(`no target ${name} in project.pbxproj`);
    return found[1];
  }

  /** A target's build phases of one kind. */
  const phasesOf = (name: string, isa: string) =>
    (nativeTarget(name).buildPhases as string[]).map((id) => objects[id]!).filter((phase) => phase.isa === isa);

  /** The names of what a target's frameworks phase links. */
  const linkedBy = (name: string) =>
    phasesOf(name, "PBXFrameworksBuildPhase").flatMap(({ files }) =>
      (files as string[]).map((id) => objects[objects[id]!.fileRef as string]!.path!.split("/").at(-1)),
    );

  const configuration = ([, object]: [string, PbxObject]) => ({
    name: object.name as string,
    file: object.baseConfigurationReference as string | undefined,
    settings: object.buildSettings as { [key: string]: Pbx },
  });
  /** A target's build configurations. */
  const configurationsOf = (name: string) =>
    (objects[nativeTarget(name).buildConfigurationList as string]!.buildConfigurations as string[]).map((id) =>
      configuration([id, objects[id]!]),
    );
  const configurations = all("XCBuildConfiguration").map(configuration);

  return { objects, all, groupPath, nativeTarget, phasesOf, linkedBy, configurationsOf, configurations };
}

const project = read(`${apple}/peoples-chat.xcodeproj/project.pbxproj`);
const { objects, all, groupPath, configurations } = xcodeProject(project);

/** Every value the Xcode project gives a build setting: one per configuration and level that sets it. */
const settings = (key: string) => configurations.flatMap((configuration) => configuration.settings[key] ?? []);

interface Target {
  type: string;
  configFiles: { [configuration: string]: string };
  sources: { path: string }[];
  info: { path: string; properties: { [key: string]: Plist } };
  entitlements: { path: string; properties: { [key: string]: Plist } };
  settings: { base: { [key: string]: boolean | string | string[] } };
  dependencies: { framework?: string; sdk?: string; target?: string; embed?: boolean }[];
  preBuildScripts: { name: string; script: string; outputFiles: string[] }[];
}

interface Spec {
  options: { bundleIdPrefix: string };
  settingGroups: { app: { base: { [key: string]: string } } };
  targets: { "peoples-chat_iOS": Target; NotificationService?: Target };
}

const spec = parse(read(`${apple}/project.yml`)) as Spec;
const target = spec.targets["peoples-chat_iOS"];
const info = plist(`${apple}/peoples-chat_iOS/Info.plist`);
const entitlements = plist(`${apple}/peoples-chat_iOS/peoples-chat_iOS.entitlements`);
const config = xcconfig(`${apple}/Config/Shared.xcconfig`);

describe("identity", () => {
  it("is the app of tauri.conf.json, with its id, version and name", () => {
    expect(new Set(settings("PRODUCT_BUNDLE_IDENTIFIER"))).toEqual(new Set([id]));
    expect((info.CFBundleURLTypes as { CFBundleURLName: string }[]).map((type) => type.CFBundleURLName)).toEqual([id]);
    expect([info.CFBundleShortVersionString, info.CFBundleVersion]).toEqual([conf.version, conf.version]);
    expect(info.CFBundleDisplayName).toBe("$(PC_DISPLAY_NAME)");
    expect(config.get("PC_DISPLAY_NAME")).toBe(conf.productName);
  });

  it("runs on iPhone and iPad from the minimum system of tauri.conf.json, in White Noise's orientations", () => {
    expect(new Set(settings("IPHONEOS_DEPLOYMENT_TARGET"))).toEqual(new Set([conf.bundle.iOS.minimumSystemVersion]));
    expect(new Set(settings("TARGETED_DEVICE_FAMILY"))).toEqual(new Set(["1,2"]));
    const orientations = ["Portrait", "LandscapeLeft", "LandscapeRight"].map((name) => `UIInterfaceOrientation${name}`);
    expect(new Set(info.UISupportedInterfaceOrientations as string[])).toEqual(new Set(orientations));
    expect(new Set(info["UISupportedInterfaceOrientations~ipad"] as string[])).toEqual(
      new Set([...orientations, "UIInterfaceOrientationPortraitUpsideDown"]),
    );
  });

  it("declares no non-exempt encryption, as whitenoise-ios/Info.plist does, in the plist and its source (#937)", () => {
    expect(info.ITSAppUsesNonExemptEncryption).toBe(false);
    expect(target.info.properties.ITSAppUsesNonExemptEncryption).toBe(false);
  });

  it("carries no White Noise name", () => {
    const committed = [info, entitlements].map((value) => JSON.stringify(value));
    expect(committed.join() + [...config].join()).not.toMatch(/white ?noise|dev\.ipf/i);
  });
});

describe("entitlements", () => {
  it("has the App Group, under the name the app reads from its Info.plist", () => {
    expect(entitlements["com.apple.security.application-groups"]).toEqual(["$(APP_GROUP_IDENTIFIER)"]);
    expect(info.AppGroupIdentifier).toBe("$(APP_GROUP_IDENTIFIER)");
    expect(config.get("APP_GROUP_IDENTIFIER")).toBe(`group.${id}`);
  });

  it("has a keychain group behind the team's prefix", () => {
    expect(entitlements["keychain-access-groups"]).toEqual(["$(KEYCHAIN_ACCESS_GROUP)"]);
    expect(config.get("KEYCHAIN_ACCESS_GROUP")).toBe(`$(AppIdentifierPrefix)${id}`);
  });

  it("has APNs' development environment in a debug build and production in a release build, as White Noise (#1088)", () => {
    expect(entitlements["aps-environment"]).toBe("$(APS_ENVIRONMENT)");
    // Xcode reads the inner name first: CONFIGURATION is the configuration's name.
    expect(config.get("APS_ENVIRONMENT")).toBe("$(APS_ENVIRONMENT_$(CONFIGURATION))");
    const names = configurations.filter((configuration) => "INFOPLIST_FILE" in configuration.settings).map(({ name }) => name);
    expect(names.map((name) => config.get(`APS_ENVIRONMENT_${name}`))).toEqual(["development", "production"]);
    expect(names).toEqual(["debug", "release"]);
    // Nothing in the project sets it over the file.
    expect(settings("APS_ENVIRONMENT")).toEqual([]);
  });

  it("let links on the web address open the app, as Android's verified filter does (#371)", () => {
    expect(entitlements["com.apple.developer.associated-domains"]).toEqual([`applinks:${webHost}`]);
    // The same paths as Android's filter: what the domain's apple-app-site-association names.
    const manifest = read("src-tauri/gen/android/app/src/main/AndroidManifest.xml");
    const filter = /<intent-filter android:autoVerify="true">[\s\S]*?<\/intent-filter>/.exec(manifest)?.[0] ?? "";
    expect(filter).toContain(`android:host="${webHost}"`);
    // A build with push has the same entitlements (the equality of the two specs is checked below).
    const push = parse(read(PUSH_TEMPLATE)) as Spec;
    expect(push.targets["peoples-chat_iOS"].entitlements.properties).toEqual(entitlements);
  });

  it("are used, with the settings file, by both configurations", () => {
    expect(settings("CODE_SIGN_ENTITLEMENTS")).toEqual(Array(2).fill("peoples-chat_iOS/peoples-chat_iOS.entitlements"));
    expect(project.match(/baseConfigurationReference = \w+ \/\* Shared\.xcconfig \*\//g)).toHaveLength(2);
  });

  it("name no signing team", () => {
    expect(project + [...config.keys()].join()).not.toMatch(/DEVELOPMENT_TEAM|PROVISIONING_PROFILE/);
    expect(conf.bundle.iOS.developmentTeam).toBeUndefined();
  });
});

describe("permissions", () => {
  const catalog = JSON.parse(read(`${apple}/peoples-chat_iOS/InfoPlist.xcstrings`));
  const purposes = Object.keys(info).filter((key) => /^NS.*UsageDescription$/.test(key));

  it("asks for what the planned features use, and nothing else", () => {
    expect(purposes.sort()).toEqual([
      "NSBluetoothAlwaysUsageDescription",
      "NSCameraUsageDescription",
      "NSFaceIDUsageDescription",
      "NSLocationWhenInUseUsageDescription",
      "NSMicrophoneUsageDescription",
      "NSPhotoLibraryAddUsageDescription",
      "NSPhotoLibraryUsageDescription",
    ]);
  });

  it("asks only to add to the photo library for Save to phone, when it is first pressed (#1063)", () => {
    expect(info.NSPhotoLibraryAddUsageDescription).toBe(
      "peoples.chat saves photos and videos to your photo library only when you choose Save to phone.",
    );
    const plugin = read("plugins/share/ios/Sources/SharePlugin.swift");
    expect(plugin.match(/requestAuthorization\(for: \.addOnly\)/g)).toHaveLength(1);
    expect(plugin).toMatch(/@objc func saveToPhotos\(_ invoke: Invoke\)[\s\S]*?requestAuthorization\(for: \.addOnly\)/);
  });

  it("reads the photo library only for the attach sheet's recent photos, asked when the strip is first shown (#1062)", () => {
    expect(info.NSPhotoLibraryUsageDescription).toContain("newest photos and videos when you add an attachment");
    // With limited access the strip shows only what the user chose; iOS does not offer to choose more at each launch.
    expect(info.PHPhotoLibraryPreventAutomaticLimitedAccessAlert).toBe(true);
    const plugin = read("plugins/share/ios/Sources/SharePlugin.swift");
    // Asked only from recentMedia, which the sheet calls when it shows the strip; never at launch.
    expect(plugin.match(/requestAuthorization\(for: \.readWrite\)/g)).toHaveLength(1);
    expect(plugin).toMatch(/@objc func recentMedia\(_ invoke: Invoke\)[\s\S]*?requestAuthorization\(for: \.readWrite\)/);
    expect(plugin).toContain('case .limited: return "limited"');
    expect(plugin).toContain("options.fetchLimit = limit");
  });

  it("asks for the location only while the app is used, to share it (#1008)", () => {
    expect(info.NSLocationWhenInUseUsageDescription).toBe(
      "peoples.chat uses your location only when you choose to share it in an encrypted chat.",
    );
    expect(Object.keys(info)).not.toContain("NSLocationAlwaysAndWhenInUseUsageDescription");
  });

  it("asks for Bluetooth for the radio, and keeps its link in the background (#1044)", () => {
    expect(info.NSBluetoothAlwaysUsageDescription).toContain("MeshCore radio");
    // `bluetooth-central`: the radio's link and the relaunch for it (state restoration). `audio`: calls (#1000). No other.
    expect(info.UIBackgroundModes).toEqual(["audio", "bluetooth-central"]);
    expect(read("plugins/radio/ios/Sources/RadioPlugin.swift")).toContain(
      "options[CBCentralManagerOptionRestoreIdentifierKey] = RadioPolicy.restoreIdentifier",
    );
  });

  it("keeps a call's sound in the background, held by CallKit, and names calls among what the microphone is for (#1000)", () => {
    expect(info.UIBackgroundModes).toContain("audio");
    expect(info.NSMicrophoneUsageDescription).toContain("encrypted calls");
    const plugin = read("plugins/call/ios/Sources/CallPlugin.swift");
    expect(plugin).toContain("CXProvider(configuration: configuration)");
    expect(plugin).toContain("configuration.includesCallsInRecents = false");
  });

  it("names the profile photo among what the camera is for (#1012)", () => {
    expect(info.NSCameraUsageDescription).toContain("take your profile photo");
  });

  it("names video calls among what the camera is for, and calls among what the microphone is for (#998)", () => {
    expect(info.NSCameraUsageDescription).toContain("show you in encrypted video calls");
    expect(info.NSMicrophoneUsageDescription).toContain("for encrypted calls");
  });

  it("says why in the words of the string catalog", () => {
    expect(catalog.sourceLanguage).toBe("en");
    expect(Object.keys(catalog.strings).sort()).toEqual(purposes.sort());
    for (const key of purposes) {
      expect(info[key]).toBe(catalog.strings[key].localizations.en.stringUnit.value);
      expect(info[key]).toMatch(/^peoples\.chat /);
    }
  });
});

// Tauri makes the project, Info.plist and entitlements from project.yml: what differs would be lost on the next run.
describe("project.yml", () => {
  const app = spec.settingGroups.app.base;

  it("has the whole Info.plist, but for XcodeGen's own keys", () => {
    expect(new Set(settings("INFOPLIST_FILE"))).toEqual(new Set([target.info.path]));
    expect(info).toEqual({
      CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
      CFBundleExecutable: "$(EXECUTABLE_NAME)",
      CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: "$(PRODUCT_NAME)",
      CFBundlePackageType: "APPL",
      ...target.info.properties,
    });
  });

  it("has the permission texts, the display name, the App Group and the version", () => {
    const { properties } = target.info;
    const purposes = Object.keys(info).filter((key) => /^NS.*UsageDescription$/.test(key));
    expect(purposes).toHaveLength(7);
    for (const key of [...purposes, "CFBundleDisplayName", "AppGroupIdentifier", "PHPhotoLibraryPreventAutomaticLimitedAccessAlert"]) {
      expect([key, properties[key]]).toEqual([key, info[key]]);
    }
    const versions = [properties.CFBundleShortVersionString, properties.CFBundleVersion];
    expect(versions, "src-tauri/gen/apple/README.md says how to change it").toEqual([conf.version, conf.version]);
  });

  it("has the entitlements", () => {
    expect(new Set(settings("CODE_SIGN_ENTITLEMENTS"))).toEqual(new Set([target.entitlements.path]));
    expect(Object.keys(entitlements).sort()).toEqual([
      "aps-environment",
      "com.apple.developer.associated-domains",
      "com.apple.security.application-groups",
      "keychain-access-groups",
    ]);
    expect(target.entitlements.properties).toEqual(entitlements);
  });

  it("has the identity and the minimum system", () => {
    expect([app.PRODUCT_BUNDLE_IDENTIFIER, app.PRODUCT_NAME]).toEqual([id, conf.productName]);
    expect(spec.options.bundleIdPrefix).toBe(id);
    // As text: YAML reads 18.0 as the number 18.
    const minimum = /^ {2}deploymentTarget:\n {4}iOS: (.+)$/m.exec(read(`${apple}/project.yml`))?.[1];
    expect(new Set(settings("IPHONEOS_DEPLOYMENT_TARGET"))).toEqual(new Set([minimum]));
  });

  it("has the settings of both configurations, and their file", () => {
    const ofTarget = configurations.filter((configuration) => "INFOPLIST_FILE" in configuration.settings);
    expect(ofTarget.map(({ name }) => name)).toEqual(["debug", "release"]);
    expect(Object.keys(target.configFiles)).toEqual(["debug", "release"]);
    // XcodeGen writes booleans as Xcode does.
    const xcode = (value: boolean | string | string[]) => (typeof value === "boolean" ? (value ? "YES" : "NO") : value);
    for (const { name, file, settings: actual } of ofTarget) {
      expect(groupPath(file!)).toBe(target.configFiles[name]);
      for (const [key, value] of Object.entries({ ...app, ...target.settings.base })) {
        expect([name, key, actual[key]]).toEqual([name, key, xcode(value)]);
      }
    }
  });

  it("has the script that compiles Rust, and what the app links", () => {
    expect(target.preBuildScripts).toHaveLength(1);
    expect(target.preBuildScripts[0]!.script).toMatch(/^npm run -- tauri ios xcode-script /);
    const phases = all("PBXShellScriptBuildPhase").map(([, phase]) => phase);
    expect(phases.map(({ name, shellScript, outputPaths }) => ({ name, script: shellScript, outputFiles: outputPaths })))
      .toEqual(target.preBuildScripts.map(({ name, script, outputFiles }) => ({ name, script, outputFiles })));
    const linked = all("PBXFrameworksBuildPhase").flatMap(([, { files }]) =>
      (files as string[]).map((id) => objects[objects[id]!.fileRef as string]!.path!.split("/").at(-1)),
    );
    expect(linked.sort()).toEqual(target.dependencies.map(({ framework, sdk }) => framework ?? sdk).sort());
  });

  it("links the system frameworks the call engine needs, which Xcode's last link would otherwise miss (#1077)", () => {
    // libwebrtc's RTCVideoEncoderH264/H265 and RTCH264ProfileLevelId use VideoToolbox; nothing else in libapp.a names it.
    const sdk = target.dependencies.flatMap(({ sdk }) => sdk ?? []);
    expect(sdk).toContain("VideoToolbox.framework");
    const linked = all("PBXFrameworksBuildPhase").flatMap(([, { files }]) =>
      (files as string[]).map((id) => objects[objects[id]!.fileRef as string]!),
    );
    expect(linked.filter(({ sourceTree }) => sourceTree === "SDKROOT").map(({ path }) => path)).toContain(
      "System/Library/Frameworks/VideoToolbox.framework",
    );
  });

  it("is what the release workflow's signing step expects", () => {
    const signed = signProject(read(`${apple}/project.yml`), "TEAM123456", "Store");
    expect(signed).toContain('    settings:\n      base:\n        CODE_SIGN_STYLE: "Manual"\n');
  });
});

describe("build", () => {
  it("compiles Rust with the environment MDK's Odin build needs, from Xcode as well", () => {
    expect(project).toMatch(/shellScript = "npm run -- tauri ios xcode-script /);
    const { tauri } = JSON.parse(read("package.json")).scripts;
    expect(tauri).toMatch(/^node scripts\/with-tools\.ts /);
    expect(read("scripts/with-tools.ts")).toContain("env.ODIN = odin");
  });

  it("makes the project from the committed spec", () => {
    expect(conf.bundle.iOS.template).toBe(`${apple}/project.yml`);
    // `tauri ios init` renders the template: braces would be taken as placeholders, and lost on the next run.
    expect(read(conf.bundle.iOS.template)).not.toContain("{{");
  });

  it("has every file the Xcode project names", () => {
    const made = [
      "assets", // the front end: `tauri ios build` makes the folder
      "libapp.a", // the Rust library: "Build Rust Code" puts it in Externals, where the library search paths find it
    ];
    const named = all("PBXFileReference")
      // Not ours to commit: what Apple's SDK has, and the app the build makes.
      .filter(([, { sourceTree }]) => sourceTree !== "SDKROOT" && sourceTree !== "BUILT_PRODUCTS_DIR")
      .map(([id]) => groupPath(id))
      .filter((path) => !made.includes(path))
      .concat(...["INFOPLIST_FILE", "CODE_SIGN_ENTITLEMENTS"].map((key) => settings(key) as string[]));
    // What the target needs has to be named at all.
    expect(named).toEqual(
      expect.arrayContaining([
        "Assets.xcassets",
        "Config/Shared.xcconfig",
        "LaunchScreen.storyboard",
        "Sources/peoples-chat/bindings/bindings.h",
        "Sources/peoples-chat/main.mm",
        "peoples-chat_iOS/Info.plist",
        "peoples-chat_iOS/InfoPlist.xcstrings",
        "peoples-chat_iOS/peoples-chat_iOS.entitlements",
      ]),
    );
    // In git and on disk: a file that is only here would be missing from a checkout.
    const git = (...args: string[]) =>
      execFileSync("git", ["ls-files", "-z", ...args, "--", apple], { encoding: "utf8" }).split("\0");
    const deleted = git("--deleted");
    const files = git().filter((file) => !deleted.includes(file));
    expect(named.filter((path) => !files.some((file) => `${file}/`.startsWith(`${apple}/${path}/`)))).toEqual([]);
  });

  it("shows our launcher icon", () => {
    const icon = (folder: string) => readFileSync(`${folder}/AppIcon-512@2x.png`);
    expect(icon(`${apple}/Assets.xcassets/AppIcon.appiconset`).equals(icon("src-tauri/icons/ios"))).toBe(true);
  });
});

// #1092: the notification extension is embedded only in builds with push (scripts/ios-push.ts, docs/push.md). The default
// project, which CI's `ios init --ci` makes for the simulator and App Store builds, signs the app alone.
describe("the default project has no notification extension (#1092)", () => {
  it("has the app as its only target, embeds nothing and depends on nothing", () => {
    expect(Object.keys(spec.targets)).toEqual(["peoples-chat_iOS"]);
    expect(target.dependencies.filter((dependency) => dependency.target)).toEqual([]);
    expect(all("PBXNativeTarget").map(([, { name }]) => name)).toEqual(["peoples-chat_iOS"]);
    expect(all("PBXCopyFilesBuildPhase")).toEqual([]);
    expect(all("PBXTargetDependency")).toEqual([]);
    expect(project).not.toContain("NotificationService");
    expect(hasNotificationExtension(project)).toBe(false);
  });

  it("is the one tauri.conf.json names, so a plain `ios init` makes it", () => {
    expect(conf.bundle.iOS.template).toBe(`${apple}/project.yml`);
    expect(read(XCODE_PROJECT)).toBe(project);
  });
});

const extensionName = "NotificationService";
const pushSpec = parse(read(PUSH_TEMPLATE)) as Spec;
const extension = pushSpec.targets.NotificationService!;
/** What a target's spec links: its frameworks and system frameworks, not the targets it embeds. */
const linkedIn = (spec: Target) => spec.dependencies.flatMap(({ framework, sdk }) => framework ?? sdk ?? []);

describe("the switch between the two projects (#1092)", () => {
  const tauri = (...args: string[]) => ["node_modules/@tauri-apps/cli/tauri.js", "ios", ...args];

  it("reads the feature push from the ways Tauri takes features", () => {
    expect(iosBuildWithPush(tauri("build", "--features", "push"))).toBe(true);
    expect(iosBuildWithPush(tauri("build", "--debug", "--features=calls-media,push"))).toBe(true);
    expect(iosBuildWithPush(tauri("dev", "-f", "calls-media push"))).toBe(true);
    expect(iosBuildWithPush(tauri("run", "-fpush"))).toBe(true);
    expect(iosBuildWithPush(tauri("build", "--target", "aarch64-sim", "--ci"))).toBe(false);
    expect(iosBuildWithPush(tauri("build", "--features", "pushy"))).toBe(false);
    // After `--` the arguments are Xcode's.
    expect(iosBuildWithPush(tauri("build", "--", "--features", "push"))).toBe(false);
    // Commands that build nothing with Xcode, and Xcode's own call of Tauri.
    expect(iosBuildWithPush(tauri("init", "--ci"))).toBeUndefined();
    expect(iosBuildWithPush(tauri("xcode-script", "--configuration", "debug"))).toBeUndefined();
    expect(iosBuildWithPush(["cargo", "test", "--features", "push"])).toBeUndefined();
    expect(iosBuildWithPush(["node_modules/@tauri-apps/cli/tauri.js", "android", "build", "--features", "push"])).toBeUndefined();
  });

  it("lets a build use the project that fits its features, and refuses the other", () => {
    const withExtension = "/* NotificationService.appex in Embed App Extensions */";
    expect(iosProjectProblem(tauri("build"), () => project)).toBeUndefined();
    expect(iosProjectProblem(tauri("build", "--features", "push"), () => withExtension)).toBeUndefined();
    expect(iosProjectProblem(tauri("build", "--features", "push"), () => project)).toContain(
      `npm run tauri -- ios init --ci --config ${PUSH_IOS_CONFIG}`,
    );
    expect(iosProjectProblem(tauri("build"), () => withExtension)).toContain("npm run tauri -- ios init --ci)");
    expect(iosProjectProblem(tauri("init", "--ci"), () => withExtension)).toBeUndefined();
  });

  it("is checked before Tauri starts, for every npm script that builds the app", () => {
    // The committed project has no extension, so a build with push stops at once, saying what to run.
    const run = spawnSync(
      "node",
      ["scripts/with-tools.ts", "node", "-e", "process.exit(0)", "ios", "build", "--features", "push"],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toContain("with-tools: an iOS build with the feature push needs the notification extension");
    const plain = spawnSync("node", ["scripts/with-tools.ts", "node", "-e", "process.exit(0)", "ios", "build"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(plain.status, plain.stderr).toBe(0);
    expect(JSON.parse(read("package.json")).scripts.tauri).toMatch(/^node scripts\/with-tools\.ts /);
  });

  it("generates the project with the extension from project.push.yml", () => {
    expect(JSON.parse(read(PUSH_IOS_CONFIG))).toEqual({ bundle: { iOS: { template: PUSH_TEMPLATE } } });
    // Tauri renders the template with Handlebars, as project.yml.
    expect(read(PUSH_TEMPLATE)).not.toContain("{{");
  });

  it("is project.yml with the extension, the app's dependency on it, and Tauri's Rust step moved into it", () => {
    const { NotificationService: added, ...targets } = pushSpec.targets;
    expect(Object.keys(targets)).toEqual(["peoples-chat_iOS"]);
    const app = targets["peoples-chat_iOS"];
    // The app embeds it, so Xcode builds it first; two steps that name the same library would not build.
    expect(app.dependencies.at(-1)).toEqual({ target: extensionName, embed: true });
    expect(app.preBuildScripts).toBeUndefined();
    expect(added!.preBuildScripts).toEqual(target.preBuildScripts);
    const back = { ...app, dependencies: app.dependencies.slice(0, -1), preBuildScripts: added!.preBuildScripts };
    expect({ ...pushSpec, targets: { "peoples-chat_iOS": back } }).toEqual(spec);
    // It links what the app links: the same library.
    expect(linkedIn(added!)).toEqual(linkedIn(target));
  });
});

const xcodegen = (() => {
  if (process.platform !== "darwin") return undefined;
  return spawnSync("xcodegen", ["--version"], { stdio: "ignore" }).status === 0 ? true : undefined;
})();

// What `ios init --ci --config src-tauri/tauri.ios-push.conf.json` makes: Tauri writes the template to project.yml and
// runs XcodeGen. Here XcodeGen runs on project.push.yml in a copy of the committed folder, so nothing committed changes.
describe.runIf(xcodegen)("the project of a build with push (#1092)", () => {
  let folder: string;
  let push: ReturnType<typeof xcodeProject>;
  const made = (path: string) => join(folder, path);

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "peoples-chat-push-project-"));
    // What a checkout has, and what is not committed yet.
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", apple], {
      encoding: "utf8",
    })
      .split("\0")
      .filter((file) => file && existsSync(file));
    for (const file of files) {
      const to = made(file.slice(apple.length + 1));
      mkdirSync(join(to, ".."), { recursive: true });
      cpSync(file, to);
    }
    // What a build makes: the Rust library's folder and the front end.
    for (const dir of ["Externals", "assets"]) mkdirSync(made(dir), { recursive: true });
    const generated = spawnSync("xcodegen", ["generate", "--quiet", "--spec", "project.push.yml"], {
      cwd: folder,
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(generated.status, generated.stdout + generated.stderr).toBe(0);
    push = xcodeProject(readFileSync(made("peoples-chat.xcodeproj/project.pbxproj"), "utf8"));
  }, 180_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("embeds the extension in the app's PlugIns folder, and builds it first", () => {
    expect(push.all("PBXNativeTarget").map(([, { name }]) => name).sort()).toEqual([extensionName, "peoples-chat_iOS"]);
    expect(push.nativeTarget(extensionName).productType).toBe("com.apple.product-type.app-extension");
    const embed = push.phasesOf("peoples-chat_iOS", "PBXCopyFilesBuildPhase");
    // 13: the PlugIns folder.
    expect(embed.map(({ dstSubfolderSpec }) => dstSubfolderSpec)).toEqual(["13"]);
    const copied = (embed[0]!.files as string[]).map((file) => push.objects[push.objects[file]!.fileRef as string]!.path);
    expect(copied).toEqual(["NotificationService.appex"]);
    const dependencies = (push.nativeTarget("peoples-chat_iOS").dependencies as string[]).map((id) => push.objects[id]!);
    expect(dependencies.map((dependency) => push.objects[dependency.target as string]!.name)).toEqual([extensionName]);
    expect(hasNotificationExtension(readFileSync(made("peoples-chat.xcodeproj/project.pbxproj"), "utf8"))).toBe(true);
  });

  it("compiles Rust once, in the extension, and each target links the library", () => {
    const script = ({ name, shellScript, outputPaths }: PbxObject) => ({ name, script: shellScript, outputFiles: outputPaths });
    const [rust] = extension.preBuildScripts;
    expect(rust!.script).toMatch(/^npm run -- tauri ios xcode-script /);
    expect(push.all("PBXShellScriptBuildPhase").map(([, phase]) => script(phase))).toEqual([
      { name: rust!.name, script: rust!.script, outputFiles: rust!.outputFiles },
    ]);
    expect(push.phasesOf(extensionName, "PBXShellScriptBuildPhase")).toHaveLength(1);
    expect(push.phasesOf("peoples-chat_iOS", "PBXShellScriptBuildPhase")).toEqual([]);
    expect(push.linkedBy("peoples-chat_iOS").sort()).toEqual(linkedIn(target).sort());
    expect(push.linkedBy(extensionName).sort()).toEqual(linkedIn(extension).sort());
  });

  it("has the app's settings as in the default project", () => {
    const app = (configurations: { name: string; settings: { [key: string]: Pbx } }[]) =>
      configurations.map(({ name, settings }) => ({ name, settings }));
    const defaults = xcodeProject(project);
    expect(app(push.configurationsOf("peoples-chat_iOS"))).toEqual(app(defaults.configurationsOf("peoples-chat_iOS")));
  });

  it("gives the extension the settings of project.push.yml in both configurations, over the app's settings file", () => {
    const configurations = push.configurationsOf(extensionName);
    expect(configurations.map(({ name }) => name)).toEqual(["debug", "release"]);
    const xcode = (value: boolean | string | string[]) => (typeof value === "boolean" ? (value ? "YES" : "NO") : value);
    for (const { name, file, settings: actual } of configurations) {
      expect(push.groupPath(file!)).toBe(extension.configFiles[name]);
      expect(actual.PRODUCT_BUNDLE_IDENTIFIER).toBe(`${id}.NotificationService`);
      expect(actual.INFOPLIST_FILE).toBe(extension.info.path);
      expect(actual.CODE_SIGN_ENTITLEMENTS).toBe(extension.entitlements.path);
      for (const [key, value] of Object.entries(extension.settings.base)) {
        expect([name, key, actual[key]]).toEqual([name, key, xcode(value)]);
      }
      // Built for the same architectures as the app, from the same library folders.
      for (const key of ["ARCHS", "LIBRARY_SEARCH_PATHS[arch=arm64]", "LIBRARY_SEARCH_PATHS[arch=x86_64]", "EXCLUDED_ARCHS[sdk=iphoneos*]"]) {
        expect([key, actual[key]]).toEqual([key, xcode(target.settings.base[key]!)]);
      }
    }
  });

  it("makes the Info.plists and entitlements that are committed", () => {
    for (const file of [
      "NotificationService/Info.plist",
      "NotificationService/NotificationService.entitlements",
      "peoples-chat_iOS/Info.plist",
      "peoples-chat_iOS/peoples-chat_iOS.entitlements",
    ]) {
      expect([file, plist(made(file))]).toEqual([file, plist(`${apple}/${file}`)]);
    }
  });

  it("names only files that are in git", () => {
    const built = ["assets", "libapp.a"];
    const named = push
      .all("PBXFileReference")
      .filter(([, { sourceTree }]) => sourceTree !== "SDKROOT" && sourceTree !== "BUILT_PRODUCTS_DIR")
      .map(([id]) => push.groupPath(id))
      .filter((path) => !built.includes(path));
    expect(named).toEqual(
      expect.arrayContaining([
        "NotificationService/Info.plist",
        "NotificationService/NotificationService.entitlements",
        "NotificationService/NotificationService.swift",
        "NotificationService/NotificationService-Bridging-Header.h",
        "NotificationService/NotificationContentDecorator.swift",
        "NotificationService/NotificationServiceWakeCoordinator.swift",
        "NotificationService/WakeReport.swift",
      ]),
    );
    const files = execFileSync("git", ["ls-files", "-z", "--", apple], { encoding: "utf8" }).split("\0");
    expect(named.filter((path) => !files.some((file) => `${file}/`.startsWith(`${apple}/${path}/`)))).toEqual([]);
  });
});

// Card 7 of docs/push-plan.md: whitenoise-ios's NotificationServiceExtension target, over the Rust wake collector.
describe("the notification extension (#1092)", () => {
  const folder = `${apple}/${extensionName}`;
  const extensionInfo = plist(`${folder}/Info.plist`);
  const extensionEntitlements = plist(`${folder}/NotificationService.entitlements`);
  const swift = (file: string) => read(`${folder}/${file}`);

  it("is an app extension of the notification service", () => {
    expect(extension.type).toBe("app-extension");
    expect(extension.settings.base.PRODUCT_BUNDLE_IDENTIFIER).toBe(`${id}.NotificationService`);
    expect(extensionInfo.NSExtension).toEqual({
      NSExtensionPointIdentifier: "com.apple.usernotifications.service",
      NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).NotificationService",
    });
    expect(swift("NotificationService.swift")).toContain("final class NotificationService: UNNotificationServiceExtension {");
  });

  it("has the app's version, App Group and display name, and its Info.plist is all in project.push.yml", () => {
    expect([extensionInfo.CFBundleShortVersionString, extensionInfo.CFBundleVersion]).toEqual([conf.version, conf.version]);
    expect(extensionInfo.AppGroupIdentifier).toBe(info.AppGroupIdentifier);
    expect(extensionInfo.CFBundleDisplayName).toBe(info.CFBundleDisplayName);
    expect(extensionInfo).toEqual({
      CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
      CFBundleExecutable: "$(EXECUTABLE_NAME)",
      CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: "$(PRODUCT_NAME)",
      CFBundlePackageType: "XPC!",
      ...extension.info.properties,
    });
  });

  it("shares the App Group and the keychain group with the app, and has no other entitlement, as White Noise's", () => {
    expect(extensionEntitlements).toEqual({
      "com.apple.security.application-groups": entitlements["com.apple.security.application-groups"]!,
      "keychain-access-groups": entitlements["keychain-access-groups"]!,
    });
    expect(extension.entitlements.properties).toEqual(extensionEntitlements);
  });

  it("calls the wake collector as its header declares it, through the bridging header", () => {
    const header = read("src-tauri/include/peoples_chat_wake.h");
    expect(header).toContain("char *pc_wake_collect(const char *app_data_dir, uint32_t max_wait_ms, uint32_t waited_ms);");
    expect(header).toContain("void pc_wake_free(char *json);");
    expect(swift("NotificationService-Bridging-Header.h")).toContain('#include "peoples_chat_wake.h"');
    expect(extension.settings.base.HEADER_SEARCH_PATHS).toBe("$(inherited) $(PROJECT_DIR)/../../include");
    const service = swift("NotificationService.swift");
    expect(service).toContain("pc_wake_collect(path, 0, waitedMs)");
    expect(service).toContain("defer { pc_wake_free(answer) }");
    // The Rust side's names.
    expect(read("src-tauri/src/wake/ffi.rs")).toMatch(/pub unsafe extern "C" fn pc_wake_collect\(\s*app_data_dir: \*const c_char,\s*max_wait_ms: u32,\s*waited_ms: u32,\s*\)/);
  });

  it("opens the folder the app opens in the App Group's container", () => {
    const product = /const PRODUCT_DIRECTORY: &str = "([^"]+)";/.exec(read("core/crates/domain/src/session/lifecycle/app_group.rs"))?.[1];
    expect(swift("NotificationService.swift")).toContain(`static let productDirectory = "${product}"`);
    expect(swift("NotificationService.swift")).toContain('Bundle.main.object(forInfoDictionaryKey: "AppGroupIdentifier")');
  });

  it("gives its notifications the keys the app's taps, Reply and Mark as read read", () => {
    const keys = (text: string) =>
      Object.fromEntries([...text.matchAll(/static let (\w+) = "([^"]+)"/g)].map(([, name, value]) => [name, value]));
    const app = keys(read("plugins/notify/ios/Sources/NotifyPlugin.swift"));
    const ours = keys(/enum NotificationKeys \{[\s\S]*?\n\}/.exec(swift("NotificationContentDecorator.swift"))![0]);
    expect(Object.keys(ours).length).toBe(10);
    for (const [name, value] of Object.entries(ours)) expect([name, value]).toEqual([name, app[name]]);
  });

  it("falls back to the words the push server sends and the wake collector's generic text", () => {
    const decorator = swift("NotificationContentDecorator.swift");
    expect(decorator).toContain('static let title = "peoples.chat"');
    expect(decorator).toContain('static let body = "New encrypted message"');
    expect(read("docs/push-plan.md")).toContain('`alert_title = "peoples.chat"`, `alert_body = "New encrypted message"`');
  });

  it("carries no White Noise name", () => {
    // The Swift names its White Noise sources in comments, as CLAUDE.md asks; what is built carries none.
    const committed = [extensionInfo, extensionEntitlements, extension].map((value) => JSON.stringify(value));
    expect(committed.join()).not.toMatch(/white ?noise|dev\.ipf/i);
    for (const file of ["NotificationService.swift", "NotificationServiceWakeCoordinator.swift", "NotificationContentDecorator.swift"]) {
      expect(swift(file).replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/white ?noise|dev\.ipf/i);
    }
  });
});
