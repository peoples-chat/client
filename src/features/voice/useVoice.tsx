// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift (showsMic, ComposerVoiceChromePresentation,
// voiceGesture), ConversationView.swift (beginVoicePress, endVoicePress, stopLockedVoiceRecording, cancelVoiceRecording, the
// composer going away) and whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the mic of a desktop: a click starts and
// Finish ends, "A voice message is sent on its own"), Core/WorkspaceState+Media.swift (toggleVoiceRecording)
// Voice messages in the composer of an open conversation, for its screen. See docs/voice.md.
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { toasts } from "../../ui";
import type { Attachments } from "../conversation/attach/useAttachments";
import { readPreview } from "../conversation/attach/preview";
import type { ComposerTakeover } from "../conversation/composer/Composer";
import type { Composing } from "../conversation/composer/useComposer";
import { webMicrophone } from "./microphone";
import { isAudio, voiceOf } from "./model";
import { createRecorder, type Microphone, type Recorder, type RecordingFailure, type VoiceRecording } from "./recorder";
import { isVoiceRequested, subscribeVoiceRequest, takeVoiceRequest } from "./voiceRequest";
import { CancelRecordingButton, FinishRecordingButton, MicButton, RecordingStatus, SendRecordingButton, VoiceDraft } from "./Recording";
import "./voice.css";

export interface VoiceSetup {
  composing: Composing;
  attachments: Attachments;
  scopeId: string;
  /** The chat: a call that failed can ask it to start a voice message (voiceRequest.ts). */
  groupIdHex?: string;
  /** Whether this conversation can take media. */
  mediaEnabled?: boolean;
  /** A message is edited: there is no mic then. */
  editing?: boolean;
  /** After a voice message was sent, as for `timeline.showLatest()`. */
  onSent?: () => void;
  /** The web view's, unless another is given (tests). */
  microphone?: Microphone;
  /** Whether the mic is held (a phone) or clicked (a desktop); by default as the layout is. */
  hold?: boolean;
}

export interface Voice {
  /** For the composer's `idle`: the mic of a phone. */
  idle: ReactNode;
  /** For the composer's `trailing`: the mic of a desktop. */
  trailing: ReactNode;
  /** For the composer's `takeover`: the recording, or the voice note in the draft. */
  takeover: ComposerTakeover | null;
  recorder: Recorder;
}

/**
 * The mic, which follows by itself whether something is written: a keystroke redraws it, not the conversation. A desktop's is
 * not for a message with text or files (ComposerVoiceChromePresentation); a held one is shown only while nothing is.
 */
function ComposerMic({
  composer,
  hasAttachments,
  state,
  hold,
  blocked,
  onPress,
}: {
  composer: Pick<Composing["model"], "subscribe" | "state">;
  hasAttachments: boolean;
  state: Parameters<typeof MicButton>[0]["state"];
  hold: Parameters<typeof MicButton>[0]["hold"];
  /** Not to be used now, whatever is written. */
  blocked: boolean;
  onPress: (byKeyboard: boolean) => void;
}) {
  const t = useT();
  const written = useSyncExternalStore(composer.subscribe, () => composer.state().text.trim() !== "");
  const recording = state.phase.type !== "idle";
  const sentAlone = !hold && (written || hasAttachments);
  return (
    <MicButton
      state={state}
      label={sentAlone ? t("voice.sent-alone") : t("voice.voice-message")}
      disabled={blocked || (!recording && sentAlone)}
      hold={hold}
      onPress={onPress}
    />
  );
}

const recorders = new WeakMap<object, Recorder>();

function recorderFor(owner: object, microphone: Microphone, bitsPerSecond: () => Promise<number | null>): Recorder {
  let recorder = recorders.get(owner);
  if (!recorder) {
    recorder = createRecorder({ microphone, bitsPerSecond });
    recorders.set(owner, recorder);
  }
  return recorder;
}

export function useVoice({
  composing,
  attachments,
  scopeId,
  groupIdHex,
  mediaEnabled = true,
  editing = false,
  onSent,
  microphone = webMicrophone,
  hold: holds,
}: VoiceSetup): Voice {
  const t = useT();
  const backend = useBackend();
  const { columns } = useLayout();
  const hold = holds ?? columns === 1;
  const { model: composer, state: composerState, availability } = composing;
  const voice = useMemo(() => voiceOf({ backend, scopeId, composer, attach: attachments.model }), [backend, scopeId, composer, attachments.model]);
  const recorder = useMemo(
    () => recorderFor(composer, microphone, () => backend.commands.voiceBitsPerSecond()),
    [composer, microphone, backend],
  );
  const state = useSyncExternalStore(recorder.subscribe, recorder.state);
  const adding = useSyncExternalStore(voice.subscribe, voice.adding);
  const canSend = availability?.canSend === true;
  const active = state.phase.type !== "idle";

  const latest = useRef({ canSend, editing, onSent });
  useEffect(() => {
    latest.current = { canSend, editing, onSent };
  });

  const add = (recording: VoiceRecording | null, sendsWhenReady: boolean) => {
    if (!recording) return;
    const { canSend: can, editing: isEditing, onSent: sent } = latest.current;
    void voice.add(recording, { sendsWhenReady, isEditing, canSend: can, onSent: sent });
  };
  const failed = (failure: RecordingFailure) => voice.recordingFailed(failure);
  /** At ten minutes the recording waits in the draft. */
  const limitReached = (recording: VoiceRecording) => add(recording, false);

  // Leaving the conversation throws a recording away; so does starting an edit.
  useEffect(() => () => recorder.cancelIfActive(), [recorder]);
  useEffect(() => {
    if (editing) recorder.cancelIfActive();
  }, [editing, recorder]);
  // A composer that goes away keeps what was recorded, in the draft.
  const shown = availability !== null && availability.inactive === null;
  useEffect(() => {
    // `add` reads what it needs when it runs.
    if (!shown) void recorder.finishIfActive().then((recording) => add(recording, false));
  }, [shown, recorder]);

  const hasAttachments = composerState.attachments.length > 0;
  const ready = composerState.draft !== "loading" && attachments.state.staging.length === 0 && !adding;

  /** As `canBeginMediaSelection`: media is allowed here, and the draft is there. */
  const mayBegin = () => {
    if (!mediaEnabled) {
      toasts.warning({ title: t("attach.unavailable") });
      return false;
    }
    return ready;
  };

  const press = (byKeyboard: boolean) => {
    // A click on a desktop, or a key anywhere, starts a recording that needs no holding.
    if (hold && !byKeyboard) return;
    if (active) return;
    if (!mayBegin()) return;
    voice.holdBegan();
    recorder.beginLocked(failed, limitReached);
  };

  // "Voice message" of a call that failed opens the chat with the recorder ready (UI spec U27): a recording that needs no
  // holding starts once the draft is there. A chat that cannot be written in drops the request.
  const requested = useSyncExternalStore(subscribeVoiceRequest, () => isVoiceRequested(scopeId, groupIdHex));
  const unusable = editing || availability === null || availability.inactive !== null;
  const startable = canSend && ready && !active;
  useEffect(() => {
    if (!requested || !(unusable || startable) || !takeVoiceRequest(scopeId, groupIdHex)) return;
    if (unusable || !mayBegin()) return;
    voice.holdBegan();
    recorder.beginLocked(failed, limitReached);
    // `mayBegin`, `failed` and `limitReached` read what they need when they run.
  }, [requested, unusable, startable, scopeId, groupIdHex, voice, recorder]);

  const holdHandlers = hold
    ? {
        onBegin() {
          if (!mayBegin()) return;
          voice.holdBegan();
          recorder.beginPress(failed, limitReached);
        },
        onMove: (translation: { x: number; y: number }) => recorder.updateDrag(translation),
        onEnd(translation: { x: number; y: number }) {
          // A fast slide can cross the cancel line only in the release.
          recorder.updateDrag(translation);
          void recorder.endPress().then((recording) => add(recording, true));
        },
      }
    : undefined;

  // The composer shows `idle` only while nothing is written, so the text is not asked here.
  const showsMic = !editing && (!hasAttachments || active);
  const mic = (
    <ComposerMic
      composer={composer}
      hasAttachments={hasAttachments}
      state={state}
      hold={holdHandlers}
      // Until the draft is there, as `canBeginMediaSelection`; a recording under way keeps it.
      blocked={!active && (!availability?.canSend || !ready)}
      onPress={press}
    />
  );

  const onlyAudio = composerState.attachments.length === 1 && composerState.attachments[0] && isAudio(composerState.attachments[0]) ? composerState.attachments[0] : null;
  const draft = onlyAudio && attachments.state.staging.length === 0 ? onlyAudio : null;

  let takeover: ComposerTakeover | null = null;
  if (active) {
    const held = hold && !(state.phase.type === "recording" && state.phase.locked);
    const locked = state.phase.type === "recording" && state.phase.locked;
    takeover = {
      held: hold && !locked,
      body: (
        <>
          <CancelRecordingButton onCancel={() => recorder.cancel()} />
          <RecordingStatus state={state} held={held} />
        </>
      ),
      end: !hold ? (
        <FinishRecordingButton onFinish={() => void recorder.stopLocked().then((recording) => add(recording, false))} />
      ) : locked ? (
        <SendRecordingButton onSend={() => void recorder.stopLocked().then((recording) => add(recording, true))} />
      ) : (
        // The same mic throughout the hold, so that its release still reaches the recorder.
        mic
      ),
    };
  } else if (draft && !editing) {
    takeover = {
      body: (
        <VoiceDraft
          key={draft.id}
          attachment={draft}
          load={async () => {
            const kept = voice.recordedBytes(draft.id);
            const revision = composer.revision();
            const blob = kept ?? (revision === null ? null : await readPreview(backend, scopeId, revision, draft));
            // Asked again only after a failure: a pause resumes the same sound.
            return blob ? URL.createObjectURL(blob) : null;
          }}
          release={(url) => URL.revokeObjectURL(url)}
          onRemove={() => void voice.remove(draft.id)}
        />
      ),
    };
  }

  return {
    idle: hold && showsMic ? mic : null,
    trailing: !hold && !editing ? mic : null,
    takeover,
    recorder,
  };
}
