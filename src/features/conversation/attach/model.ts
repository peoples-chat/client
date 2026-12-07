// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaDraftStrip: what is staged, the
// refused files beside it, the upload states), whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift,
// whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (stage: the message is parked at the Send tap, #1080) and
// MediaComposerViews.swift (PhotoLibraryPickerView: one at a time, in the order picked; the first error beside the rest),
// ConversationView.swift (appendMediaDraft, addFileAttachments: new sound replaces the earlier sound and the text),
// MessageMediaAttachment.swift (MediaDraftProcessor.draftsKept; the quality from MediaQualityStore)
// The attachments of one conversation's draft: adding them, refusing them, removing them, and sending them with the text.
import type {
  Backend,
  DraftAttachmentStaging,
  MediaUploadLimits,
  OutgoingAttachment,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { bytesSource, stageAttachment, type Transfer } from "../../../backend/uploads";
import { attachmentRefusalText } from "../../../i18n/attachmentRefusal";
import { presentError, t, userFacingError } from "../../../i18n";
import { toasts } from "../../../ui";
import { sendQuality } from "../../media/quality";
import { kindOf, type MediaKind } from "../../media/rules";
import { isPicked, type PickedFile, releasePicked } from "../../share/pickMedia";
import { type ComposerModel, newToken } from "../composer/model";
import { sizeNotice } from "../composer/sizeLimit";
import { admit, budgetCost, type Candidate, type RejectionReason } from "./admission";
import { type ChosenFile, isChosen, releaseChosen } from "./chooseFiles";
import type { OutgoingStore } from "./outgoing";

/** What can be added: the web view's files, the phone picker's copies, and the files of a computer's open panel. */
export type AddedFile = File | PickedFile | ChosenFile;

/** The picker's copies and the open panel's files go into the draft as files, not through the web view. */
const outsideThePage = (file: AddedFile): file is PickedFile | ChosenFile => isPicked(file) || isChosen(file);

/** A file on its way into the draft. */
export interface Staging {
  id: string;
  name: string | null;
  kind: MediaKind;
  /** 0 to 1, once known. */
  progress: number | null;
  /** What it may take of the message's bound. */
  cost: number;
  /** The Mac's picker is still copying it (`reserve`): it has no name yet. */
  copying?: true;
}

/** A file that was refused. It stays beside the others until it is dismissed, files are added again, or the message is sent. */
export interface Rejection {
  id: string;
  /** Null for a pasted picture. */
  name: string | null;
  kind: MediaKind;
  reason: RejectionReason;
}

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
 * Before sound goes into the draft, from the recorder or as a file: the earlier sound and the text leave it, as White Noise's
 * `appendMediaDraft` has it. Answers the draft, and the attachments taken out.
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
  groupIdHex: string;
  composer: ComposerModel;
  /** Where a media message goes at its Send (#1080). */
  outgoing: OutgoingStore;
}

const empty: AttachState = { staging: [], rejections: [] };

/** What the outbox keeps of a draft's attachment. */
const outgoingAttachment = ({
  id,
  fileName,
  mediaType,
  plaintextSize,
  dim,
  thumbhash,
  durationSeconds,
}: SelectedMessageDraftAttachment): OutgoingAttachment => ({
  id,
  fileName,
  mediaType,
  plaintextSize,
  dim: dim ?? null,
  thumbhash: thumbhash ?? null,
  durationSeconds: durationSeconds ?? null,
});

export function createAttachments({ backend, scopeId, groupIdHex, composer, outgoing }: AttachOptions) {
  const { commands } = backend;
  let state = empty;
  const listeners = new Set<() => void>();
  /** The copies under way, by the staging tile's id. */
  const transfers = new Map<string, Transfer<unknown>>();
  /** Taken out before their turn came. */
  const withdrawn = new Set<string>();
  /** The tiles of what the Mac's picker is still copying (#1078), by id: `add` takes their place. */
  const reserved = new Set<string>();
  let limits: Promise<MediaUploadLimits> | null = null;

  function set(change: Partial<AttachState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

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

  const uploadLimits = () => {
    limits ??= commands.mediaUploadLimits();
    return limits;
  };

  function rejected(name: string | null, type: string, reason: RejectionReason): Rejection {
    return { id: crypto.randomUUID(), name, kind: name === null ? "image" : kindOf(type, name), reason };
  }

  function changeStaging(id: string, change: Partial<Staging>) {
    set({ staging: state.staging.map((item) => (item.id === id ? { ...item, ...change } : item)) });
  }

  /** Into the draft, after what it has. */
  async function stage(file: AddedFile, origin: Origin, item: Staging) {
    const name = nameOf(file, origin);
    try {
      const outcome = await composer.changeDraft(async (current) => {
        if (withdrawn.has(item.id)) return { draft: current, value: { type: "cancelled" } as DraftAttachmentStaging };
        // Sound takes the place of the earlier sound and of the text, whatever it comes from.
        const draft = item.kind === "audio" ? (await clearedForAudio(backend, scopeId, current)).draft : current;
        const request = {
          attachmentId: crypto.randomUUID(),
          // The photo picker's copy and the open panel's file go by the back end's handle; MDK copies them.
          source: await sourceOf(file),
          fileName: name,
          mediaType: file.type || null,
          quality: sendQuality(),
          voice: false,
          durationSeconds: null,
          waveformSamples: [],
        };
        const transfer = stageAttachment(backend, scopeId, draft.revision, request, ({ fraction }) =>
          changeStaging(item.id, { progress: fraction }),
        );
        transfers.set(item.id, transfer);
        const answer: DraftAttachmentStaging = await transfer.done;
        return { draft: answer.type === "staged" ? (answer.draft as SelectedMessageDraft) : draft, value: answer };
      });
      if (outcome.type === "refused") {
        set({ rejections: [...state.rejections, rejected(name, file.type, { type: "other", text: attachmentRefusalText(outcome.refusal) })] });
      }
    } catch (error) {
      set({ rejections: [...state.rejections, rejected(name, file.type, { type: "other", text: userFacingError(error) })] });
    } finally {
      release(file);
      transfers.delete(item.id);
      withdrawn.delete(item.id);
      set({ staging: state.staging.filter(({ id }) => id !== item.id) });
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Tiles for what the Mac's picker is still copying (#1078), shown as soon as it closes; a video's copy can take a while.
     * `add` takes their place when the files come, or `unreserve` takes them away. Answers their ids, in the order picked.
     */
    reserve(kinds: readonly MediaKind[]): string[] {
      const items = kinds.map(
        (kind): Staging => ({ id: crypto.randomUUID(), name: null, kind, progress: null, cost: 0, copying: true }),
      );
      for (const { id } of items) reserved.add(id);
      set({ staging: [...state.staging, ...items] });
      return items.map(({ id }) => id);
    },

    /** Takes the tiles `reserve` gave away: nothing came, or it is not wanted. */
    unreserve(ids: readonly string[]) {
      for (const id of ids) reserved.delete(id);
      const gone = new Set(ids);
      if (state.staging.some(({ id }) => gone.has(id))) set({ staging: state.staging.filter(({ id }) => !gone.has(id)) });
    },

    /**
     * Adds files in this order. What does not fit is refused at once, the rest is read and added one after the other, and
     * refused by the back end as it says. The refusals of earlier files are dismissed. `replacing`: the tiles `reserve` gave
     * for them, in the same order; a file whose tile was taken out meanwhile is not added.
     */
    async add(given: readonly AddedFile[], origin: Origin, replacing: readonly string[] = []): Promise<void> {
      // A tile is taken once: the same answer a second time is not added again.
      const unwanted = new Set(replacing.flatMap((id, index) => (reserved.has(id) ? [] : [index])));
      for (const id of replacing) reserved.delete(id);
      const files = given.filter((file, index) => {
        if (!unwanted.has(index)) return true;
        release(file);
        return false;
      });
      if (files.length === 0) {
        for (const file of files) release(file);
        this.unreserve(replacing);
        return;
      }
      const placeholders = new Set(replacing);
      const known = await uploadLimits();
      const candidates: Candidate[] = files.map((file) => ({
        name: nameOf(file, origin),
        type: file.type,
        size: file.size,
      }));
      // New sound is measured beside what stays: not the sound it replaces.
      const addingAudio = candidates.some(({ name, type }) => name !== null && kindOf(type, name) === "audio");
      const adding = state.staging.filter(({ kind }) => !addingAudio || kind !== "audio").map(({ cost }) => cost);
      const existing = draftsKept(composer.state().attachments, addingAudio).map(({ plaintextSize }) => plaintextSize);
      // Files from the picker and the open panel are not carried by the web view.
      const inlineOnly = !files.every(outsideThePage);
      const admission = admit(candidates, { limits: known, existing, adding, inlineOnly });
      const rejections = admission.rejected.map(({ index, reason }) => {
        const file = files[index] as AddedFile;
        release(file);
        const candidate = candidates[index] as Candidate;
        return rejected(candidate.name, candidate.type, reason);
      });
      const items = admission.admitted.map((index): [AddedFile, Staging] => {
        const file = files[index] as AddedFile;
        const candidate = candidates[index] as Candidate;
        const kind = candidate.name === null ? "image" : kindOf(candidate.type, candidate.name);
        const cost = budgetCost(candidate, known);
        return [file, { id: crypto.randomUUID(), name: candidate.name, kind, progress: null, cost }];
      });
      const staging = state.staging.filter(({ id }) => !placeholders.has(id));
      set({ rejections, staging: [...staging, ...items.map(([, item]) => item)] });
      // Sound goes alone: the text goes, as for a voice note.
      if (items.some(([, item]) => item.kind === "audio")) composer.setText("");
      await Promise.all(items.map(([file, item]) => stage(file, origin, item)));
    },

    /** Takes an attachment out of the draft; one still on its way in is cancelled. */
    async remove(id: string): Promise<void> {
      // What the picker is still copying: its tile goes now, and its file when it comes.
      if (reserved.has(id)) {
        this.unreserve([id]);
        return;
      }
      const staging = state.staging.find((item) => item.id === id);
      if (staging) {
        withdrawn.add(id);
        await transfers.get(id)?.cancel();
        return;
      }
      try {
        await composer.changeDraft(async (current) => {
          const draft = await unwrap(
            commands.saveMessageDraftInputsIfRevision(
              scopeId,
              current.revision,
              current.draft?.content ?? "",
              current.draft?.replyToMessageIdHex ?? null,
              [{ type: "removed", id }],
            ),
          );
          return { draft, value: undefined };
        });
      } catch (error) {
        toasts.error({ title: userFacingError(error) });
      }
    },

    dismiss(id: string) {
      set({ rejections: state.rejections.filter((item) => item.id !== id) });
    },

    /** How many more the message can take, at least one: what the photo picker is opened for. */
    async room(): Promise<number> {
      const known = await uploadLimits();
      return Math.max(1, known.maxAttachmentCount - composer.state().attachments.length - state.staging.length);
    },

    /** Whether Send can take the attachments now: none is on its way in. */
    canSend: () => composer.state().attachments.length > 0 && state.staging.length === 0,

    /**
     * Sends the draft's attachments with the text and the answer, at once (#1080, ComposerModel.stage): the composer is empty
     * and the message is in the conversation as sending when this returns true. The back end copies the attachments out of the
     * draft and uploads and sends them behind the screen (`sendDraftMedia`); the conversation follows it there. Should the back
     * end not take it, everything is in the composer again.
     */
    send(canSend: boolean, onSent?: () => void): boolean {
      if (!canSend || !this.canSend() || composer.state().draft === "loading") return false;
      if (composer.overage() !== null) {
        toasts.error(sizeNotice(t, true));
        return false;
      }
      const attachments = composer.state().attachments;
      const ids = attachments.map(({ id }) => id);
      const id = crypto.randomUUID();
      const clientToken = newToken();
      const taken = composer.takeForMedia(ids);
      outgoing.begin({
        id,
        groupIdHex,
        clientToken,
        text: taken.text,
        shown: taken.shown,
        replyToMessageIdHex: taken.replyTo,
        attachments: attachments.map(outgoingAttachment),
      });
      composer.mediaOnItsWay(outgoing.whenSettled([id]));
      set({ rejections: [] });
      onSent?.();
      const run = async () => {
        try {
          const sent = await composer.changeDraft(async (current) => {
            // The message is what the composer had at the Send, whatever was saved of it.
            const draft = await unwrap(
              commands.saveMessageDraftInputsIfRevision(scopeId, current.revision, taken.text, taken.replyTo, []),
            );
            const answer = await unwrap(commands.sendDraftMedia(scopeId, draft.revision, ids, id, clientToken));
            return { draft: answer.draft, value: answer.outgoing };
          });
          outgoing.answered(sent);
          composer.resave();
        } catch (error) {
          outgoing.abandon(id);
          composer.giveBack(taken, ids);
          toasts.error(presentError(t("composer.send-failed"), error));
        }
      };
      void run();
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
