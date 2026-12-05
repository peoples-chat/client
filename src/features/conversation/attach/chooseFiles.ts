// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the composer's `.fileImporter`,
// several files, its failure reported to the user)
// The computer's open panel, for the + menu's Photos and Videos and Files. The back end opens it and keeps what was chosen; the
// page gets a handle for each file, never its path, and the file goes into the draft without being read into the page.
import type { Backend, ChooseOutcome, ChooserKind } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { t } from "../../../i18n";
import { toasts } from "../../../ui";

/** A file from the open panel: what a `File` tells about itself, and the handle that names it. */
export interface ChosenFile {
  readonly chosen: true;
  readonly handle: string;
  readonly name: string;
  /** Empty when its extension says nothing. */
  readonly type: string;
  readonly size: number;
}

export const isChosen = (file: object): file is ChosenFile => "chosen" in file && file.chosen === true;

/**
 * Opens the panel for `kind`. The files in the order chosen, none when the user cancelled; null when there is no panel or it
 * failed, which the user is told. What was chosen but could not be read is told too.
 */
export async function chooseFiles(backend: Backend, kind: ChooserKind): Promise<ChosenFile[] | null> {
  let answer: ChooseOutcome;
  try {
    answer = await unwrap(backend.commands.chooseAttachmentFiles(kind, t(kind === "files" ? "attach.option-files" : "attach.option-photos")));
  } catch {
    answer = { type: "failed" };
  }
  if (answer.type !== "chosen") {
    if (answer.type === "failed") toasts.error({ title: t("attach.chooser-failed") });
    return null;
  }
  if (answer.failed > 0) toasts.error({ title: t("share.picked-unreadable") });
  return answer.files.map(({ handle, fileName, mediaType, byteCount }) => ({
    chosen: true,
    handle,
    name: fileName,
    type: mediaType,
    size: byteCount,
  }));
}

/** Gives a handle back that the draft will not take; it need not be waited for. The file stays where it is. */
export function releaseChosen(backend: Backend, file: ChosenFile) {
  void backend.commands.releaseChosenFile(file.handle).catch(() => {});
}
