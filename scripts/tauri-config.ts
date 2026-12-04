// SPDX-License-Identifier: AGPL-3.0-only
// The Tauri configuration of a platform, as Tauri reads it: tauri.conf.json with tauri.<platform>.conf.json merged over
// it (a JSON merge patch: objects merge, null removes, anything else replaces). The phones have an identifier of their
// own there, so a script that names the app on a phone takes it from here, not from tauri.conf.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Platform = "android" | "ios" | "linux" | "macos" | "windows";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value);

/** RFC 7396, as Tauri's json_patch::merge: `patch` over `base`. */
export function merge(base: Json | undefined, patch: Json): Json {
  if (!isObject(patch)) return patch;
  const result: { [key: string]: Json } = isObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = merge(result[key], value);
  }
  return result;
}

/** The configuration Tauri builds `platform` with; without a platform, tauri.conf.json alone. */
export function tauriConfig(root: string, platform?: Platform): { [key: string]: Json } {
  const dir = join(root, "src-tauri");
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Json;
  let config = read("tauri.conf.json");
  const file = platform === undefined ? undefined : `tauri.${platform}.conf.json`;
  if (file !== undefined && existsSync(join(dir, file))) config = merge(config, read(file));
  return config as { [key: string]: Json };
}

/** The app's identifier on `platform`: its bundle id on iOS, its application id on Android. */
export function identifier(root: string, platform?: Platform): string {
  return tauriConfig(root, platform).identifier as string;
}
