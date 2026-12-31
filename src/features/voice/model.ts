// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (beginVoicePress, endVoicePress,
// stopLockedVoiceRecording, addVoiceRecording) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Media.swift
// (toggleVoiceRecording, finishVoiceRecording)
// A recording becomes the draft's voice note: the core's composer puts it in place of an earlier one and of the text, and
// says whether the hold that ended it sends it (conversation/composer/voice.rs). The page records, and keeps the bytes of the
// last recording to play it back.
import type { Backend } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { bytesSource } from "../../backend/uploads";
import { attachmentRefusalText } from "../../i18n/attachmentRefusal";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import { type AttachModel, isAudio } from "../conversation/attach/model";
import type { ComposerModel } from "../conversation/composer/model";
import { sendQuality } from "../media/quality";
import type { RecordingFailure, VoiceRecording } from "./recorder";

export { isAudio };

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
  const { commands } = backend;
  const { groupIdHex } = composer;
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

    /** A hold began: what the composer has now decides whether its recording is sent at once. After what was typed. */
    holdBegan() {
      void composer.inTurn(() => commands.beginComposerVoiceHold(scopeId, groupIdHex));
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
      adding += 1;
      changed();
      try {
        const source = await bytesSource(recording.blob);
        const { mediaType, durationSeconds, waveformSamples } = recording;
        const outcome = await composer.inTurn(() =>
          unwrap(
            commands.addComposerVoiceNote(
              scopeId,
              groupIdHex,
              { source, mediaType, durationSeconds, waveformSamples },
              sendsWhenReady,
              isEditing,
              sendQuality(),
            ),
          ),
        );
        if (outcome.type === "limitReached") {
          toasts.warning({ title: t("attach.limit-reached", { count: outcome.maxCount }) });
          return false;
        }
        if (outcome.type === "refused") {
          toasts.error({ title: t("voice.could-not-add"), message: attachmentRefusalText(outcome.refusal) });
          return false;
        }
        if (outcome.type !== "added") return false;
        // It took the place of any other sound.
        recorded.clear();
        recorded.set(outcome.attachmentId, recording.blob);
        if (outcome.sends) attach.send(canSend, onSent);
        return true;
      } catch (error) {
        toasts.error(presentError(t("voice.could-not-add"), error));
        return false;
      } finally {
        adding -= 1;
        changed();
      }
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
