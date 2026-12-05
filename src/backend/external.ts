// SPDX-License-Identifier: AGPL-3.0-only
import { invoke, isTauri } from "@tauri-apps/api/core";
import { commands } from "./bindings";

/** What the app hands to the system's browser. The window's capability (src-tauri/capabilities/main.json) allows no more. */
const web = /^https?:\/\//i;

/**
 * Opens `url` outside the app; `false` when it cannot. The app asks Tauri's opener, which hands it to the system's browser;
 * it must not use `window.open`: a web view without windows of its own (Android's) returns itself, and the page would
 * replace the app. A plain browser does it in a new window, which is not told where it was opened from.
 */
export async function openExternal(url: string): Promise<boolean> {
  if (isTauri()) {
    if (!web.test(url)) return false;
    return invoke("plugin:opener|open_url", { url }).then(
      () => true,
      () => false,
    );
  }
  return openInNewWindow(url);
}

/** A place for Android's maps app; the window's capability allows `geo:` for it. */
const geo = /^geo:-?\d+(\.\d+)?,-?\d+(\.\d+)?(\?q=-?\d+(\.\d+)?,-?\d+(\.\d+)?)?$/;

/**
 * Opens a shared location in a maps app; `false` when it cannot. A web link goes as `openExternal` takes it (on an iPhone an
 * Apple Maps link opens Maps); a `geo:` place goes to Android's own maps app.
 */
export async function openMaps(url: string): Promise<boolean> {
  if (!geo.test(url)) return openExternal(url);
  if (isTauri()) {
    return invoke("plugin:opener|open_url", { url }).then(
      () => true,
      () => false,
    );
  }
  return openInNewWindow(url);
}

/** A plain browser's way: a new window, which is not told where it was opened from. */
function openInNewWindow(url: string): boolean {
  const opened = window.open("about:blank", "_blank");
  if (!opened) return false;
  opened.opener = null;
  opened.location.href = url;
  return true;
}

/** What became of a save: the name it has where it went (`null`: the browser's own download), or that it did not happen. */
export type SavedExternally = { saved: true; fileName: string | null } | { saved: false; cancelled: boolean };

/**
 * Puts what is at `url`, an attachment's address, where the user keeps their files. A plain browser downloads it. On a
 * computer the back end writes it to the download folder (see docs/desktop.md); `folderTitle` is the panel's title when it
 * has to ask for one. A phone has no place to save to yet, and its web view drops downloads.
 */
export async function saveExternal(
  url: string,
  fileName: string,
  { mediaType = "", folderTitle = "" }: { mediaType?: string; folderTitle?: string } = {},
): Promise<SavedExternally> {
  if (isTauri()) {
    const answer = await commands.saveAttachment(url, fileName, mediaType, folderTitle).catch(() => null);
    if (answer?.status !== "ok") return { saved: false, cancelled: false };
    return answer.data.type === "saved"
      ? { saved: true, fileName: answer.data.fileName }
      : { saved: false, cancelled: true };
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  return { saved: true, fileName: null };
}
