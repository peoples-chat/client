// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaDraftStrip: what is staged, the
// refused files beside it, the upload states), whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift,
// whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (stage: the message is parked at the Send tap, #1080) and
// MediaComposerViews.swift (PhotoLibraryPickerView: one at a time, in the order picked; the first error beside the rest),
// ConversationView.swift (appendMediaDraft, addFileAttachments: new sound replaces the earlier sound and the text),
// MessageMediaAttachment.swift (MediaDraftProcessor.draftsKept; the quality from MediaQualityStore)
// The attachments of one conversation's draft as the page has them: it reads a file once the core took it (`attach.rs`, which
// keeps the tiles, the refusals and what may be added), and gives back the copies it was handed.
import type {
  AttachmentRejection,
  Backend,
  MediaAttachmentKind,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
  StagingTile,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { bytesSource } from "../../../backend/uploads";
import { userFacingError } from "../../../i18n";
import { toasts } from "../../../ui";
import { sendQuality } from "../../media/quality";
import { kindOf } from "../../media/rules";
import { isPicked, type PickedFile, releasePicked } from "../../share/pickMedia";
import { type ComposerModel, isScopeClosed } from "../composer/model";
import { type ChosenFile, isChosen, releaseChosen } from "./chooseFiles";

/** What can be added: the web view's files, the phone picker's copies, and the files of a computer's open panel. */
export type AddedFile = File | PickedFile | ChosenFile;

/** The picker's copies and the open panel's files go into the draft as files, not through the web view. */
const outsideThePage = (file: AddedFile): file is PickedFile | ChosenFile => isPicked(file) || isChosen(file);

export type Staging = StagingTile;
export type Rejection = AttachmentRejection;

export interface AttachState {
  staging: readonly Staging[];
  rejections: readonly Rejection[];
}

/** Where the files came from. A pasted picture has no name. */
export type Origin = "picked" | "pasted" | "dropped";

/**
 * The name to send, or null for a picture pasted as such (the Mac's `pastedImage`): a browser names those `image.png` itself. A
 * file copied and pasted keeps its own name.
 */
export function nameOf(file: Pick<File, "name" | "type">, origin: Origin): string | null {
  if (file.name.trim() === "") return null;
  if (origin === "pasted" && file.type.startsWith("image/") && /^image\.(png|jpe?g|gif|webp|tiff?|bmp)$/i.test(file.name)) return null;
  return file.name;
}

export const isAudio = ({ mediaType, fileName }: Pick<SelectedMessageDraftAttachment, "mediaType" | "fileName">) =>
  kindOf(mediaType, fileName) === "audio";

/** The draft's attachments that stay beside a new one: new sound takes the place of the earlier sound (`draftsKept`). */
export const draftsKept = <T extends Pick<SelectedMessageDraftAttachment, "mediaType" | "fileName">>(
  drafts: readonly T[],
  addingAudio: boolean,
): readonly T[] => (addingAudio ? drafts.filter((draft) => !isAudio(draft)) : drafts);

/**
 * Before a voice note goes into the draft: the earlier sound and the text leave it, as White Noise's `appendMediaDraft` has
 * it. Answers the draft, and the attachments taken out.
 */
export async function clearedForAudio(
  backend: Backend,
  scopeId: string,
  current: SelectedMessageDraft,
): Promise<{ draft: SelectedMessageDraft; removed: string[] }> {
  const removed = (current.draft?.mediaAttachments ?? []).filter(isAudio).map(({ id }) => id);
  if (removed.length === 0 && (current.draft?.content ?? "") === "") return { draft: current, removed };
  const draft = await unwrap(
    backend.commands.saveMessageDraftInputsIfRevision(
      scopeId,
      current.revision,
      "",
      current.draft?.replyToMessageIdHex ?? null,
      removed.map((id) => ({ type: "removed" as const, id })),
    ),
  );
  return { draft, removed };
}

export interface AttachOptions {
  backend: Backend;
  scopeId: string;
  composer: ComposerModel;
}

export function createAttachments({ backend, scopeId, composer }: AttachOptions) {
  const { commands } = backend;
  const { groupIdHex } = composer;
  let state: AttachState = { staging: composer.state().staging, rejections: composer.state().rejections };

  /** Deletes the picker's copy, or gives the open panel's handle back. */
  const release = (file: AddedFile) => {
    if (isPicked(file)) releasePicked(backend, file);
    else if (isChosen(file)) releaseChosen(backend, file);
  };

  const sourceOf = async (file: AddedFile) => {
    if (isChosen(file)) return { type: "chosen", handle: file.handle } as const;
    if (isPicked(file)) return { type: "picked", handle: file.handle } as const;
    return bytesSource(file);
  };

  const failed = (error: unknown) => {
    if (!isScopeClosed(error)) toasts.error({ title: userFacingError(error) });
  };

  /** Brings a file the core took to its tile; it is read only now. The copy it was handed goes after. */
  async function stage(file: AddedFile, id: string) {
    try {
      // The photo picker's copy and the open panel's file go by the back end's handle; MDK copies them.
      const source = await sourceOf(file);
      await unwrap(commands.stageComposerAttachment(scopeId, groupIdHex, id, source, sendQuality()));
    } catch (error) {
      failed(error);
      await commands.removeComposerAttachment(scopeId, groupIdHex, id);
    } finally {
      release(file);
    }
  }

  return {
    /** The same object until the tiles or the refusals change. */
    state(): AttachState {
      const { staging, rejections } = composer.state();
      if (staging !== state.staging || rejections !== state.rejections) state = { staging, rejections };
      return state;
    },
    subscribe: (listener: () => void) => composer.subscribe(listener),

    /**
     * Tiles for what the Mac's picker is still copying (#1078), shown as soon as it closes; a video's copy can take a while.
     * `add` takes their place when the files come, or `unreserve` takes them away. Answers their ids, in the order picked.
     */
    async reserve(kinds: readonly MediaAttachmentKind[]): Promise<string[]> {
      try {
        return await unwrap(commands.reserveComposerAttachments(scopeId, groupIdHex, [...kinds]));
      } catch {
        return [];
      }
    },

    /** Takes the tiles `reserve` gave away: nothing came, or it is not wanted. */
    unreserve(ids: readonly string[]) {
      for (const id of ids) void commands.removeComposerAttachment(scopeId, groupIdHex, id);
    },

    /**
     * Adds files in this order. The core refuses what does not fit at once and dismisses the refusals of earlier files; the
     * rest is read and added one after the other. `replacing`: the tiles `reserve` gave for them, in the same order; a file
     * whose tile was taken out meanwhile is not added.
     */
    async add(files: readonly AddedFile[], origin: Origin, replacing: readonly string[] = []): Promise<void> {
      const candidates = files.map((file) => ({ name: nameOf(file, origin), mediaType: file.type, size: file.size }));
      // Files from the picker and the open panel are not carried by the web view.
      const inline = !files.every(outsideThePage);
      let tiles: (string | null)[];
      try {
        // After what was typed: new sound empties the text.
        tiles = await composer.inTurn(() =>
          unwrap(commands.addComposerAttachments(scopeId, groupIdHex, candidates, inline, [...replacing])),
        );
      } catch (error) {
        for (const file of files) release(file);
        failed(error);
        return;
      }
      for (const [index, file] of files.entries()) if (!tiles[index]) release(file);
      // One at a time: a file's bytes are read only when its turn comes.
      for (const [index, file] of files.entries()) {
        const id = tiles[index];
        if (id) await stage(file, id);
      }
    },

    /** Takes an attachment out of the draft; one still on its way in is cancelled. */
    async remove(id: string): Promise<void> {
      try {
        await unwrap(commands.removeComposerAttachment(scopeId, groupIdHex, id));
      } catch (error) {
        failed(error);
      }
    },

    dismiss(id: string) {
      void commands.dismissComposerRejection(scopeId, groupIdHex, id);
    },

    /** How many more the message can take, at least one: what the photo picker is opened for. */
    room: () => composer.state().room,

    /** Whether Send can take the attachments now: none is on its way in. */
    canSend: () => composer.state().attachments.length > 0 && composer.state().staging.length === 0,

    /**
     * Sends the draft's attachments with the text and the answer, at once (#1080, ComposerModel.stage): the composer is empty
     * and the core shows the message in the conversation as sending when this returns true. The core uploads and sends them
     * behind the screen; should it not take the message, everything is in the composer again.
     */
    send(canSend: boolean, onSent?: () => void): boolean {
      if (!this.canSend() || !composer.send(canSend)) return false;
      onSent?.();
      return true;
    },
  };
}

export type AttachModel = ReturnType<typeof createAttachments>;

const models = new WeakMap<ComposerModel, AttachModel>();

/** The attachments of the conversation of this composer; the same each time, as the composer is. */
export function attachmentsOf(options: AttachOptions): AttachModel {
  let model = models.get(options.composer);
  if (!model) {
    model = createAttachments(options);
    models.set(options.composer, model);
  }
  return model;
}
