// SPDX-License-Identifier: AGPL-3.0-only
// Sets manual App Store signing in the generated iOS project: `node scripts/ios-signing.ts`, with APPLE_TEAM_ID and
// PP_NAME (the provisioning profile's name) in the environment. Run `xcodegen generate` in src-tauri/gen/apple after it.
// Follows the "Configure manual code signing" step of eddie.chat's build.yml (MIT, eddiechat/client).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { identifier as appIdentifier } from "./tauri-config.ts";

const target = "peoples-chat_iOS";

/** project.yml, with the signing settings in the app's target. */
export function signProject(yml: string, team: string, profile: string): string {
  // A target's `settings: base:` comes before its `groups`, so these lines win over the shared settings.
  const base = new RegExp(`(\\n  ${target}:\\n(?:    .*\\n|\\s*\\n)*?    settings:\\n      base:\\n)`);
  if (!base.test(yml)) throw new Error(`no settings of ${target} in project.yml`);
  const settings = {
    CODE_SIGN_STYLE: "Manual",
    CODE_SIGN_IDENTITY: "Apple Distribution",
    DEVELOPMENT_TEAM: team,
    PROVISIONING_PROFILE_SPECIFIER: profile,
  };
  const lines = Object.entries(settings).map(([key, value]) => `        ${key}: ${JSON.stringify(value)}\n`);
  return yml.replace(base, (found) => found + lines.join(""));
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function exportOptions(identifier: string, team: string, profile: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>app-store-connect</string>
    <key>teamID</key>
    <string>${xml(team)}</string>
    <key>signingStyle</key>
    <string>manual</string>
    <key>signingCertificate</key>
    <string>Apple Distribution</string>
    <key>provisioningProfiles</key>
    <dict>
        <key>${xml(identifier)}</key>
        <string>${xml(profile)}</string>
    </dict>
</dict>
</plist>
`;
}

if (process.argv[1]?.endsWith("ios-signing.ts")) {
  const { APPLE_TEAM_ID, PP_NAME } = process.env;
  if (!APPLE_TEAM_ID || !PP_NAME) {
    console.error("ios-signing: APPLE_TEAM_ID and PP_NAME are not set");
    process.exit(1);
  }
  const tauri = join(import.meta.dirname, "..", "src-tauri");
  const identifier = appIdentifier(join(import.meta.dirname, ".."), "ios");
  const project = join(tauri, "gen/apple/project.yml");
  writeFileSync(project, signProject(readFileSync(project, "utf8"), APPLE_TEAM_ID, PP_NAME));
  writeFileSync(join(tauri, "gen/apple/ExportOptions.plist"), exportOptions(identifier, APPLE_TEAM_ID, PP_NAME));
  console.log("ios-signing: the project is set to manual signing");
}
