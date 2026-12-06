// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's res/values/strings.xml (media_file_unreadable). White Noise has no strip of
// recent photos; this is the design's m-attach (#1062).
// The newest photos and videos of the phone's library, for the attach sheet's strip, and one of them as a file the app copied,
// which goes into a draft by its handle as the picker's do. The first listing makes the system ask for the library; with
// limited access it holds only what the user chose, and with none it is empty.
import type { Backend, PickOutcome, RecentMediaItem } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { asPickedFile, type PickedFile } from "./pickMedia";

/** The strip's photos and videos, newest first: none on a computer, without access, or when the library could not be read. */
export async function recentMedia(backend: Backend): Promise<RecentMediaItem[]> {
  try {
    const answer = await unwrap(backend.commands.recentMedia());
    return answer.type === "recent" ? answer.items : [];
  } catch {
    return [];
  }
}

/** One of the strip's, copied into the app; null when it could not be read, which the user is told. */
export async function pickRecent(backend: Backend, token: string): Promise<PickedFile[] | null> {
  let answer: PickOutcome;
  try {
    answer = await unwrap(backend.commands.pickRecentMedia(token));
  } catch {
    answer = { type: "failed" };
  }
  if (answer.type !== "picked" || answer.files.length === 0) {
    if (answer.type !== "unsupported") toasts.error({ title: t("share.picked-unreadable") });
    return null;
  }
  return answer.files.map(asPickedFile);
}
