// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/HoldToRecordChrome.swift (HoldLockHint,
// VoiceRecordingBubble, ComposerVoiceRecordingStatus), ComposerBar.swift (the voice icon and its gesture, recordingCancelButton, the
// locked send, ComposerAudioDraftInput) and whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (VoiceRecordingComposerView,
// VoiceMessageDraftComposerView: the retry). Look after m-voice-record.
// What the composer shows while a voice message is recorded and once it waits in the draft.
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import type { SelectedMessageDraftAttachment } from "../../backend/backend";
import { useT } from "../../i18n";
import { classes, Icon, IconButton, Spinner } from "../../ui";
import { RetryIcon } from "../media/RetryIcon";
import { PauseIcon, StopIcon } from "./icons";
import type { RecorderState } from "./recorder";
import { cancelProgress, clockLabel, haloScale, lockProgress, thumbOffset, type Translation } from "./rules";
import { usePlayback } from "./usePlayback";
import { LiveWaveform, Waveform } from "./Waveform";

export interface HoldHandlers {
  /** The finger is down on the mic, at this point. */
  onBegin: () => void;
  onMove: (translation: Translation) => void;
  onEnd: (translation: Translation) => void;
}

/**
 * The mic. On a phone it is held: the hold records, and the finger is followed over the whole window until it is lifted. A press
 * without a hold (a click, a key) is `onPress`.
 */
export function MicButton({
  state,
  label,
  disabled,
  hold,
  onPress,
}: {
  state: RecorderState;
  label: string;
  disabled: boolean;
  /** Absent where the mic is clicked rather than held. */
  hold?: HoldHandlers;
  onPress: (byKeyboard: boolean) => void;
}) {
  const t = useT();
  const holding = state.phase.type !== "idle" && hold !== undefined;
  const offset = thumbOffset(state.drag);
  const cleanup = useRef<(() => void) | null>(null);
  /** The pointer pressed it: a click that follows is that press, not a key. */
  const pointed = useRef(false);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    pointed.current = true;
    if (!hold || disabled || event.button !== 0) return;
    event.preventDefault();
    const [x, y] = [event.clientX, event.clientY];
    const id = event.pointerId;
    const at = (moved: PointerEvent): Translation => ({ x: moved.clientX - x, y: moved.clientY - y });
    const move = (moved: PointerEvent) => {
      if (moved.pointerId === id) hold.onMove(at(moved));
    };
    const end = (ended: PointerEvent) => {
      if (ended.pointerId !== id) return;
      cleanup.current?.();
      // The click that may follow is still this press; one after it is not.
      setTimeout(() => (pointed.current = false), 0);
      hold.onEnd(ended.type === "pointercancel" ? { x: 0, y: 0 } : at(ended));
    };
    cleanup.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    cleanup.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      cleanup.current = null;
    };
    hold.onBegin();
  };

  return (
    <span className={classes("voice-mic", holding && "voice-mic-holding")}>
      {holding && state.phase.type === "recording" && !state.phase.locked && <LockHint progress={lockProgress(state.drag)} />}
      {holding && (
        <span
          className="voice-bubble"
          aria-hidden="true"
          style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
          data-testid="voice-bubble"
        >
          <span className="voice-halo" style={{ transform: `scale(${haloScale(state.level)})` }} />
          <span className="voice-core" />
        </span>
      )}
      <button
        type="button"
        className="ui-icon-button ui-icon-button-text voice-mic-button"
        aria-label={holding ? t("voice.voice-message") : label}
        title={label}
        disabled={disabled}
        data-testid="voice-mic"
        style={holding ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}
        onPointerDown={onPointerDown}
        onContextMenu={(event) => hold && event.preventDefault()}
        onClick={() => {
          // A hold is the pointer's; a click without one is a key, or a click where nothing is held.
          const byKeyboard = !pointed.current;
          pointed.current = false;
          if (hold && !byKeyboard) return;
          onPress(byKeyboard);
        }}
      >
        <span className="ui-button-label">
          <Icon name="mic" size={24} />
        </span>
      </button>
    </span>
  );
}

/** Above the thumb during a hold: slide up to the lock to keep recording hands-free. */
function LockHint({ progress }: { progress: number }) {
  return (
    <span className="voice-lock-hint" aria-hidden="true" style={{ transform: `translateY(${-12 * progress}px)` }} data-testid="voice-lock-hint">
      <Icon name="lock" size={20} stroke={progress >= 1 ? 2.6 : 2} />
      <span className="voice-lock-chevron" style={{ opacity: 1 - progress }}>
        <Icon name="chevron-down" size={14} />
      </span>
    </span>
  );
}

/**
 * The field while a voice message records: a blinking dot and the time; until it is locked, the slide-left-to-cancel prompt, and
 * after it the live waveform.
 */
export function RecordingStatus({ state, held }: { state: RecorderState; held: boolean }) {
  const t = useT();
  const elapsed = clockLabel(state.durationSeconds);
  const locked = !held || (state.phase.type === "recording" && state.phase.locked);
  // Said once: the live region is in the page before its text, so a screen reader hears the change. The time is a timer, which is
  // not live: it is read when the reader gets to it, not every second.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => setAnnounced(true), []);
  return (
    <div className="voice-status" data-testid="voice-status">
      <span className="ui-visually-hidden" role="status" data-testid="voice-announcement">
        {announced ? t("voice.recording-started") : ""}
      </span>
      <span className="voice-dot" aria-hidden="true" />
      <span className="voice-elapsed" role="timer" aria-label={t("voice.recording", { elapsed })} data-testid="voice-elapsed">
        {elapsed}
      </span>
      {locked ? (
        <LiveWaveform levels={state.levels} />
      ) : (
        <span
          className="voice-slide"
          aria-hidden="true"
          style={{ transform: `translateX(${Math.min(0, state.drag.x)}px)`, opacity: 1 - cancelProgress(state.drag) }}
          data-testid="voice-slide"
        >
          <Icon name="chevron-left" size={16} />
          {t("voice.slide-to-cancel")}
        </span>
      )}
    </div>
  );
}

export function CancelRecordingButton({ onCancel }: { onCancel: () => void }) {
  const t = useT();
  return (
    <span className="voice-danger">
      <IconButton icon="trash" label={t("voice.cancel-recording")} data-testid="voice-cancel" onClick={onCancel} />
    </span>
  );
}

/** Ends a locked recording on a phone, which sends it. */
export function SendRecordingButton({ onSend }: { onSend: () => void }) {
  const t = useT();
  return <IconButton icon="arrow-up" emphasis="primary" label={t("composer.send")} data-testid="voice-send" onClick={onSend} />;
}

/** Ends a recording on a desktop: it waits in the draft. */
export function FinishRecordingButton({ onFinish }: { onFinish: () => void }) {
  const t = useT();
  const label = t("voice.finish-recording");
  return (
    <button type="button" className="ui-icon-button ui-icon-button-primary" aria-label={label} title={label} data-testid="voice-finish" onClick={onFinish}>
      <span className="ui-button-label">
        <StopIcon size={18} />
      </span>
    </button>
  );
}

/** The draft's voice note in place of the text: remove it, listen to it, and how long it is. */
export function VoiceDraft({
  attachment,
  busy,
  uploadFailed,
  load,
  release,
  onRemove,
  onRetry,
}: {
  attachment: SelectedMessageDraftAttachment;
  busy: boolean;
  uploadFailed: boolean;
  load: () => Promise<string | null>;
  /** Given each address `load` answered once it is no longer played. */
  release?: (url: string) => void;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const t = useT();
  const playback = usePlayback({ id: attachment.id, duration: attachment.durationSeconds ?? null, load, release });
  const { stop } = playback;
  useEffect(() => {
    if (busy) stop();
  }, [busy, stop]);
  const duration = playback.duration;
  const playLabel = t(playback.playing ? "voice.pause" : "voice.play");
  return (
    <>
      <IconButton icon="close" label={t("voice.remove")} disabled={busy} data-testid="voice-draft-remove" onClick={onRemove} />
      <div className="voice-status voice-draft" role="group" aria-label={t("voice.voice-message")} data-testid="voice-draft">
        <button
          type="button"
          className="voice-draft-play"
          aria-label={playLabel}
          title={playLabel}
          aria-busy={playback.loading || undefined}
          data-testid="voice-draft-play"
          onClick={playback.toggle}
        >
          {playback.loading ? <Spinner size={18} /> : playback.playing ? <PauseIcon size={18} /> : playback.failed ? <RetryIcon size={18} /> : <Icon name="play" size={18} />}
        </button>
        <Waveform samples={attachment.waveformSamples} progress={playback.progress} />
        <span className="voice-elapsed" data-testid="voice-draft-time">
          {duration === null ? "" : clockLabel(duration)}
        </span>
        {uploadFailed && !busy && (
          <button type="button" className="voice-draft-play" aria-label={t("attach.retry-upload")} title={t("attach.retry-upload")} data-testid="voice-draft-retry" onClick={onRetry}>
            <RetryIcon size={16} />
          </button>
        )}
      </div>
    </>
  );
}
