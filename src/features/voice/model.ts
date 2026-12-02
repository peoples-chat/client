// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (beginVoicePress, endVoicePress,
// stopLockedVoiceRecording, addVoiceRecording, appendMediaDraft), ComposerBar.swift (ComposerDictationPresentation.sendsOnFinish),
// MessageMediaAttachment.swift (MediaDraftProcessor.preparedVoiceAttachment, draftsKept) and whitenoise-mac/whitenoise-mac/Core/
// WorkspaceState+Media.swift (toggleVoiceRecording, finishVoiceRecording)
// A recording becomes the draft's voice note: it takes the place of an earlier one and of the text, and is sent at once when the
// hold ended it and nothing else changed the composer meanwhile.
import type { Backend, DraftAttachmentStaging, SelectedMessageDraft, SelectedMessageDraftAttachment } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { bytesSource, stageAttachment } from "../../backend/uploads";
import { attachmentRefusalText } from "../../i18n/attachmentRefusal";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import type { AttachModel } from "../conversation/attach/model";
import type { ComposerModel } from "../conversation/composer/model";
import { kindOf } from "../media/rules";
import type { RecordingFailure, VoiceRecording } from "./recorder";

/** As White Noise's picker: ten attachments in a message. */
export const maxAttachmentCount = 10;

export const isAudio = ({ mediaType, fileName }: Pick<SelectedMessageDraftAttachment, "mediaType" | "fileName">) =>
  kindOf(mediaType, fileName) === "audio";

/** What the composer had when a hold began: its text, its attachments and what it answers. */
export interface ComposerSnapshot {
  text: string;
  attachmentIds: readonly string[];
  replyTo: string | null;
}

export function snapshotOf(composer: Pick<ComposerModel, "state">): ComposerSnapshot {
  const { text, attachments, replyTo } = composer.state();
  return { text, attachmentIds: attachments.map(({ id }) => id), replyTo };
}

const sameSnapshot = (a: ComposerSnapshot, b: ComposerSnapshot) =>
  a.text === b.text && a.replyTo === b.replyTo && a.attachmentIds.join() === b.attachmentIds.join();

/** A finished hold sends its recording, unless it edits a message or something else changed the composer meanwhile. */
export const sendsOnFinish = (isEditing: boolean, atHoldStart: ComposerSnapshot | null, now: ComposerSnapshot) =>
  !isEditing && atHoldStart !== null && sameSnapshot(atHoldStart, now);

/** The draft's attachments that stay beside a new voice note: no other sound. */
export const draftsKept = <T extends Pick<SelectedMessageDraftAttachment, "mediaType" | "fileName">>(drafts: readonly T[]) =>
  drafts.filter((draft) => !isAudio(draft));

/** "voice-<seconds>.m4a", as the recorder names its file. */
export function voiceFileName(mediaType: string, now = Date.now()): string {
  const subtype = mediaType.split(";")[0]?.split("/")[1] ?? "";
  const extension = subtype === "mp4" || subtype === "x-m4a" || subtype === "aac" || subtype === "" ? "m4a" : subtype;
  return `voice-${Math.floor(now / 1000)}.${extension}`;
}

/** The toast of a recording that could not start. */
export function recordingFailureText(failure: RecordingFailure): string {
  return t(failure.reason === "permissionDenied" ? "voice.permission-denied" : "voice.start-failed");
}

export interface VoiceOptions {
  backend: Backend;
  scopeId: string;
  composer: ComposerModel;
  attach: AttachModel;
}

export function createVoice({ backend, scopeId, composer, attach }: VoiceOptions) {
  let baseline: ComposerSnapshot | null = null;
  /** The bytes of the last recording, by its attachment's id, so that it is played back without reading it from MDK. */
  const recorded = new Map<string, Blob>();
  let adding = 0;
  const listeners = new Set<() => void>();
  const changed = () => [...listeners].forEach((listener) => listener());

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** A recording is on its way into the draft. */
    adding: () => adding > 0,

    /** A hold began: what the composer has now decides whether its recording is sent at once. */
    holdBegan() {
      baseline = snapshotOf(composer);
    },

    recordingFailed(failure: RecordingFailure) {
      toasts.error({ title: t("voice.could-not-record"), message: recordingFailureText(failure) });
    },

    /** The bytes of a recording made here, while it is in the draft. */
    recordedBytes: (attachmentId: string) => recorded.get(attachmentId) ?? null,

    /**
     * Puts a recording in the draft in place of its text and of an earlier voice note. With `sendsWhenReady` it is sent at once,
     * when nothing else changed the composer since the hold began. False when it was not added.
     */
    async add(recording: VoiceRecording, { sendsWhenReady = false, isEditing = false, canSend = true, onSent }: AddOptions = {}) {
      const atHoldStart = baseline;
      baseline = null;
      const sends = sendsWhenReady && sendsOnFinish(isEditing, atHoldStart, snapshotOf(composer));
      const kept = draftsKept(composer.state().attachments);
      if (kept.length >= maxAttachmentCount) {
        toasts.warning({ title: t("attach.limit-reached", { count: maxAttachmentCount }) });
        return false;
      }
      const attachmentId = crypto.randomUUID();
      adding += 1;
      changed();
      // A voice note goes alone: the text goes.
      composer.setText("");
      try {
        const outcome = await composer.changeDraft(async (current) => {
          let draft: SelectedMessageDraft = current;
          const earlier = (current.draft?.mediaAttachments ?? []).filter(isAudio);
          if (earlier.length > 0 || (current.draft?.content ?? "") !== "") {
            draft = await unwrap(
              backend.commands.saveMessageDraftInputsIfRevision(
                scopeId,
                current.revision,
                "",
                current.draft?.replyToMessageIdHex ?? null,
                earlier.map(({ id }) => ({ type: "removed" as const, id })),
              ),
            );
            for (const { id } of earlier) recorded.delete(id);
          }
          const request = {
            attachmentId,
            source: await bytesSource(recording.blob),
            fileName: voiceFileName(recording.mediaType),
            mediaType: recording.mediaType,
            quality: "standard" as const,
            voice: true,
            durationSeconds: recording.durationSeconds,
            waveformSamples: recording.waveformSamples,
          };
          const answer: DraftAttachmentStaging = await stageAttachment(backend, scopeId, draft.revision, request).done;
          return { draft: answer.type === "staged" ? (answer.draft as SelectedMessageDraft) : draft, value: answer };
        });
        if (outcome.type === "refused") {
          toasts.error({ title: t("voice.could-not-add"), message: attachmentRefusalText(outcome.refusal) });
          return false;
        }
        if (outcome.type !== "staged") return false;
        recorded.set(attachmentId, recording.blob);
      } catch (error) {
        toasts.error(presentError(t("voice.could-not-add"), error));
        return false;
      } finally {
        adding -= 1;
        changed();
      }
      if (sends) attach.send(canSend, onSent);
      return true;
    },

    /** Takes the voice note out of the draft. */
    async remove(attachmentId: string) {
      recorded.delete(attachmentId);
      await attach.remove(attachmentId);
    },
  };
}

export interface AddOptions {
  sendsWhenReady?: boolean;
  isEditing?: boolean;
  canSend?: boolean;
  onSent?: () => void;
}

export type VoiceModel = ReturnType<typeof createVoice>;

const models = new WeakMap<ComposerModel, VoiceModel>();

/** The voice notes of the conversation of this composer; the same each time, as the composer is. */
export function voiceOf(options: VoiceOptions): VoiceModel {
  let model = models.get(options.composer);
  if (!model) {
    model = createVoice(options);
    models.set(options.composer, model);
  }
  return model;
}
