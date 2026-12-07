// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (WNPhotoLibraryCropFlow: the
// system's own picker of the photo library, which needs no access to it) and whitenoise-android's
// res/values/strings.xml (media_file_unreadable)
// The phone's photo picker: photos and videos as files the app copied, which go into a draft by the handle the back end gave
// them, so they are not read into the page and may be as large as any file (512 MiB) instead of the 50 MiB the web view
// carries. The page never learns or names a path.
import type { Backend, PickedMediaFile, PickingKind, PickOutcome, Unlisten } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { t } from "../../i18n";
import { toasts } from "../../ui";

/** A photo or video from the picker: what a `File` tells about itself, and the back end's handle of the copy. */
export interface PickedFile {
  readonly picked: true;
  readonly handle: string;
  readonly name: string;
  /** Empty when the system did not say: the name's extension tells then. */
  readonly type: string;
  readonly size: number;
}

export const isPicked = (file: object): file is PickedFile => "picked" in file && file.picked === true;

export const asPickedFile = ({ handle, fileName, mediaType, byteCount }: PickedMediaFile): PickedFile => ({
  picked: true,
  handle,
  name: fileName,
  type: mediaType,
  size: byteCount,
});

/**
 * Opens the picker for at most `limit`. The files in the order picked, none when the user cancelled; null when there is no
 * picker or it failed, which the user is told. What was picked but could not be read is told too. `onChosen` hears what
 * the Mac's picker was closed with, while it copies them (#1078); a phone's picker answers at once.
 */
export async function pickMedia(
  backend: Backend,
  limit: number,
  onChosen?: (kinds: PickingKind[]) => void,
): Promise<PickedFile[] | null> {
  let answer: PickOutcome;
  let stop: Unlisten | null = null;
  try {
    if (onChosen) stop = await backend.listen("mediaPickChosen", ({ kinds }) => onChosen(kinds)).catch(() => null);
    answer = await unwrap(backend.commands.pickMedia(Math.max(1, Math.floor(limit))));
  } catch {
    answer = { type: "failed" };
  } finally {
    stop?.();
  }
  if (answer.type !== "picked") {
    if (answer.type === "failed") toasts.error({ title: t("share.picker-failed") });
    return null;
  }
  if (answer.failed > 0) toasts.error({ title: t("share.picked-unreadable") });
  return answer.files.map(asPickedFile);
}

/** Deletes the app's copy; it need not be waited for. */
export function releasePicked(backend: Backend, file: PickedFile) {
  void backend.commands.releasePickedMedia(file.handle).catch(() => {});
}
