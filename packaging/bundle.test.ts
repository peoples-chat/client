// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// The licence (LICENSE) and the notice (NOTICE.md) go into every build: AGPL-3.0 and the licences in the notice ask for
// it. Linux and Windows are tested in config.test.ts; this is macOS, iOS and Android, which take them from the main
// tauri.conf.json's bundle.resources: the bundler puts them in the Mac app's Resources, and the Tauri CLI copies them
// into the iOS project's assets folder and Android's src/main/assets before it builds.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const main = json("src-tauri/tauri.conf.json");
const resources: Record<string, string> = main.bundle.resources;
const wanted = { "../LICENSE": "LICENSE", "../NOTICE.md": "NOTICE.md" };

/** What Tauri builds with on a platform: the main file, with tauri.<platform>.conf.json merged over it. */
function platformConfig(platform: "macos" | "ios" | "android") {
  const own = `src-tauri/tauri.${platform}.conf.json`;
  if (!existsSync(own)) return main;
  const merged = structuredClone(main);
  Object.assign(merged.bundle, json(own).bundle ?? {});
  return merged;
}

describe("the licence and the notice", () => {
  it("are bundle resources, at the top of the bundle's resources", () => {
    expect(resources).toEqual(wanted);
    for (const source of Object.keys(resources)) expect(existsSync(join("src-tauri", source)), source).toBe(true);
    expect(readFileSync("LICENSE", "utf8")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  });

  it.each(["macos", "ios", "android"] as const)("go into the %s build", (platform) => {
    expect(platformConfig(platform).bundle.resources).toEqual(wanted);
    expect(platformConfig(platform).bundle.active).toBe(true);
  });

  it("are in the iOS app: project.yml bundles the assets folder they are copied to", () => {
    const project = parse(readFileSync("src-tauri/gen/apple/project.yml", "utf8"));
    const sources: { path: string; buildPhase?: string; type?: string }[] = project.targets["peoples-chat_iOS"].sources;
    expect(sources).toContainEqual({ path: "assets", buildPhase: "resources", type: "folder" });
    // The committed Xcode project, generated from project.yml, copies it too.
    expect(readFileSync("src-tauri/gen/apple/peoples-chat.xcodeproj/project.pbxproj", "utf8")).toMatch(
      /\/\* assets in Resources \*\//,
    );
  });

  it("are in the Android app: its assets folder is packaged, and the copies stay out of git", () => {
    const gradle = readFileSync("src-tauri/gen/android/app/build.gradle.kts", "utf8");
    // Android packages src/main/assets unless the build points the assets elsewhere.
    expect(gradle).not.toMatch(/assets\.srcDirs|assets\.setSrcDirs/);
    const ignored = readFileSync("src-tauri/gen/android/app/.gitignore", "utf8").split("\n");
    expect(ignored).toEqual(expect.arrayContaining(["/src/main/assets/LICENSE", "/src/main/assets/NOTICE.md"]));
  });

  it("keep Windows' own names, which merge over these", () => {
    const windows = json("src-tauri/tauri.windows.conf.json");
    expect({ ...resources, ...windows.bundle.resources }).toEqual({ "../LICENSE": "LICENSE.txt", "../NOTICE.md": "NOTICE.md" });
  });
});
