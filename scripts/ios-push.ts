// SPDX-License-Identifier: AGPL-3.0-only
// Ours: which iOS project a build may use (#1092). The notification extension, as whitenoise-ios's
// NotificationServiceExtension target, is embedded only in builds with push: the default project
// (src-tauri/gen/apple/project.yml) has no extension, so default and App Store builds sign one target, and
// project.push.yml is the same project with it. scripts/with-tools.ts refuses an iOS build whose project does not fit
// its features. See docs/push.md, "Builds with push".
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The merge patch on tauri.conf.json that makes `ios init` generate the project with the extension. */
export const PUSH_IOS_CONFIG = "src-tauri/tauri.ios-push.conf.json";
export const PUSH_TEMPLATE = "src-tauri/gen/apple/project.push.yml";
export const XCODE_PROJECT = "src-tauri/gen/apple/peoples-chat.xcodeproj/project.pbxproj";

/** The Tauri commands that build the app with Xcode. */
const BUILDS = new Set(["build", "dev", "run"]);

/** For `tauri ios build|dev|run …`, whether the feature `push` is asked for; undefined for any other command. */
export function iosBuildWithPush(args: readonly string[]): boolean | undefined {
  const at = args.indexOf("ios");
  if (at < 0 || !BUILDS.has(args[at + 1] ?? "")) return undefined;
  const features: string[] = [];
  for (let i = at + 2; i < args.length; i += 1) {
    const arg = args[i]!;
    // What follows is the runner's.
    if (arg === "--") break;
    const inline = /^(?:--features|-f)=(.*)$/s.exec(arg) ?? /^-f(.+)$/s.exec(arg);
    if (inline) features.push(inline[1]!);
    else if (arg === "--features" || arg === "-f") features.push(args[(i += 1)] ?? "");
  }
  return features.flatMap((list) => list.split(/[\s,]+/)).includes("push");
}

/** Whether an Xcode project embeds the notification extension. */
export function hasNotificationExtension(pbxproj: string): boolean {
  return pbxproj.includes("NotificationService.appex");
}

/** Why the project cannot be used for this command, or undefined when it can (or the command builds nothing on iOS). */
export function iosProjectProblem(args: readonly string[], pbxproj: () => string): string | undefined {
  const push = iosBuildWithPush(args);
  if (push === undefined) return undefined;
  const embedded = hasNotificationExtension(pbxproj());
  if (push && !embedded) {
    return (
      "an iOS build with the feature push needs the notification extension, and the Xcode project has none. Generate the " +
      `project with it first: npm run tauri -- ios init --ci --config ${PUSH_IOS_CONFIG} (docs/push.md, "Builds with push").`
    );
  }
  if (!push && embedded) {
    return (
      "the Xcode project embeds the notification extension, which only a build with the feature push has: the default " +
      "and App Store builds sign the app alone. Generate the default project again (npm run tauri -- ios init --ci), or " +
      "build with --features push."
    );
  }
  return undefined;
}

/** The check of scripts/with-tools.ts, on the repository's project. Without a project (not generated yet) Tauri says so. */
export function checkIosProject(root: string, args: readonly string[]): string | undefined {
  const path = join(root, XCODE_PROJECT);
  if (!existsSync(path)) return undefined;
  return iosProjectProblem(args, () => readFileSync(path, "utf8"));
}
