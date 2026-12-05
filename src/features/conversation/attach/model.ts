// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaDraftStrip: what is staged, the
// refused files beside it, the upload states), whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift,
// whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (submitMedia, recoverSubmission) and
// MediaComposerViews.swift (PhotoLibraryPickerView: one at a time, in the order picked; the first error beside the rest),
// ConversationView.swift (appendMediaDraft, addFileAttachments: new sound replaces the earlier sound and the text),
// MessageMediaAttachment.swift (MediaDraftProcessor.draftsKept; the quality from MediaQualityStore)
// The attachments of one conversation's draft: adding them, refusing them, removing them, and sending them with the text.
import type {
  Backend,
  DraftAttachmentStaging,
  MediaUploadLimits,
  SelectedMessageDraft,
  SelectedMessageDraftAttachment,
} from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { bytesSource, sendDraftWithAttachments, stageAttachment, type Transfer } from "../../../backend/uploads";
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
  /** While the draft's attachments are uploaded and sent: how far, when it is known. */
  sending: { progress: number | null } | null;
  /** The last upload failed: its tiles offer to try again. */
  uploadFailed: boolean;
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
}

const empty: AttachState = { staging: [], rejections: [], sending: null, uploadFailed: false };

export function createAttachments({ backend, scopeId, groupIdHex, composer }: AttachOptions) {
  const { commands } = backend;
  let state = empty;
  const listeners = new Set<() => void>();
  /** The copies under way, by the staging tile's id. */
  const transfers = new Map<string, Transfer<unknown>>();
  /** Taken out before their turn came. */
  const withdrawn = new Set<string>();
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
     * Adds files in this order. What does not fit is refused at once, the rest is read and added one after the other, and
     * refused by the back end as it says. The refusals of earlier files are dismissed.
     */
    async add(files: readonly AddedFile[], origin: Origin): Promise<void> {
      if (files.length === 0 || state.sending) {
        for (const file of files) release(file);
        return;
      }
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
      set({ rejections, staging: [...state.staging, ...items.map(([, item]) => item)], uploadFailed: false });
      // Sound goes alone: the text goes, as for a voice note.
      if (items.some(([, item]) => item.kind === "audio")) composer.setText("");
      await Promise.all(items.map(([file, item]) => stage(file, origin, item)));
    },

    /** Takes an attachment out of the draft; one still on its way in is cancelled. */
    async remove(id: string): Promise<void> {
      if (state.sending) return;
      const staging = state.staging.find((item) => item.id === id);
      if (staging) {
        withdrawn.add(id);
        await transfers.get(id)?.cancel();
        return;
      }
      set({ uploadFailed: false });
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

    /** Whether Send can take the attachments now: none is on its way in, and none is sent already. */
    canSend: () => composer.state().attachments.length > 0 && state.staging.length === 0 && state.sending === null,

    /**
     * Uploads the draft's attachments and sends them with its text and reply. True when it started; the composer is emptied when
     * MDK has the message. A refusal or a failure leaves everything in the composer, to try again.
     */
    send(canSend: boolean, onSent?: () => void): boolean {
      if (!canSend || !this.canSend() || composer.state().draft === "loading") return false;
      if (composer.overage() !== null) {
        toasts.error(sizeNotice(t, true));
        return false;
      }
      const clientToken = newToken();
      set({ sending: { progress: null }, uploadFailed: false, rejections: [] });
      const run = async () => {
        try {
          const outcome = await composer.changeDraft(async (current) => {
            const ids = current.draft?.mediaAttachments.map(({ id }) => id) ?? [];
            const transfer = sendDraftWithAttachments(backend, scopeId, current.revision, ids, clientToken, ({ fraction }) =>
              set({ sending: { progress: fraction } }),
            );
            const answer = await transfer.done;
            return { draft: answer.type === "sent" ? null : current, value: answer };
          });
          if (outcome.type === "sent") {
            composer.sentWithDraft();
            set({ sending: null });
            onSent?.();
            return;
          }
          set({ sending: null, uploadFailed: outcome.type === "refused" });
          if (outcome.type === "refused") toasts.error({ title: t("composer.send-failed"), message: attachmentRefusalText(outcome.refusal) });
        } catch (error) {
          if (await admitted(clientToken, error)) {
            composer.sentWithDraft();
            set({ sending: null });
            onSent?.();
            return;
          }
          set({ sending: null, uploadFailed: true });
          toasts.error(presentError(t("composer.send-failed"), error));
        }
      };
      void run();
      return true;
    },
  };

  /** A send that failed may have been admitted all the same (`recoverSubmission`). */
  async function admitted(clientToken: string, error: unknown): Promise<boolean> {
    if (hasCode(error, "MessageDraftRevisionConflict")) return false;
    try {
      const status = await unwrap(commands.localSendStatus(scopeId, groupIdHex, clientToken));
      return status !== null && status.type !== "rejected";
    } catch {
      return false;
    }
  }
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
