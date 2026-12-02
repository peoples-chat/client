// SPDX-License-Identifier: AGPL-3.0-only
import { isTauri } from "@tauri-apps/api/core";

/**
 * Opens `url` outside the app; `false` when it cannot. A plain browser does it in a new window, which is not told where it
 * was opened from. The app has no opener yet, and must not use `window.open`: a web view without windows of its own
 * (Android's) returns itself, and the page would replace the app.
 */
export function openExternal(url: string): boolean {
  if (isTauri()) return false;
  const opened = window.open("about:blank", "_blank");
  if (!opened) return false;
  opened.opener = null;
  opened.location.href = url;
  return true;
}

/**
 * Puts what is at `url`, an attachment's address, where the user keeps their files; `false` when it cannot. A plain browser
 * downloads it. The app has no place to save to yet, and its web view drops downloads.
 */
export function saveExternal(url: string, fileName: string): boolean {
  if (isTauri()) return false;
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  return true;
}
