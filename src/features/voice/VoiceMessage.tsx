// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageAudioAttachmentView,
// MessageAudioBubblePresentation) and whitenoise-mac/whitenoise-mac/Views/MessageMediaViews.swift (MessageAudioAttachmentPlayer,
// the speed badge). Look after m-voice-record.
// A sound in a bubble: play and pause, its waveform with what was played, the time left, and the speed.
import { useEffect } from "react";
import { tapDemand } from "../../backend/attachments";
import { useLanguage, useT } from "../../i18n";
import { classes, Icon, Spinner } from "../../ui";
import type { MediaPlace } from "../media/MediaAttachments";
import { RetryIcon } from "../media/RetryIcon";
import type { MediaItem } from "../media/rules";
import { useAttachment, useVisible } from "../media/useAttachment";
import { useSoundMetadata } from "./analysis";
import { PauseIcon } from "./icons";
import { clockLabel, rateLabel } from "./rules";
import { usePlayback } from "./usePlayback";
import { Waveform } from "./Waveform";
import "./voice.css";

export function VoiceMessage({ item, mine, place, extent }: { item: MediaItem; mine: boolean; place: MediaPlace; extent: number }) {
  const t = useT();
  const { locale } = useLanguage();
  const [visible, ref] = useVisible();
  const { scopeId, groupIdHex } = place;
  const { source, failed, loading, load } = useAttachment({
    scopeId,
    groupIdHex,
    target: item.target,
    mediaType: item.reference.mediaType,
    id: item.id,
    visible,
  });
  const metadata = useSoundMetadata(item.reference.plaintextSha256 || item.id, source);
  const playback = usePlayback({
    id: item.id,
    duration: metadata?.durationSeconds ?? null,
    load: async () => (await load(tapDemand(failed)))?.url ?? null,
  });
  // What scrolls away stops.
  const { stop } = playback;
  useEffect(() => {
    if (!visible) stop();
  }, [visible, stop]);

  const sending = item.target === null;
  const busy = sending || playback.loading || loading === "explicit" || loading === "retry";
  const showsRetry = (failed || playback.failed) && !busy;
  const duration = playback.duration ?? metadata?.durationSeconds ?? null;
  const remaining = duration === null ? null : clockLabel(duration * (1 - playback.progress));
  const label = sending
    ? t("voice.sending")
    : showsRetry
      ? t("voice.retry-download")
      : t(playback.playing ? "voice.pause" : "voice.play");
  return (
    <div
      ref={ref}
      className={classes("voice-message", mine && "voice-message-own")}
      style={{ width: extent }}
      data-testid="voice-message"
      data-state={sending ? "sending" : playback.playing ? "playing" : showsRetry ? "failed" : source ? "ready" : "waiting"}
    >
      <button
        type="button"
        className="voice-play"
        aria-label={label}
        title={label}
        disabled={sending}
        aria-busy={busy || undefined}
        data-testid="voice-play"
        onClick={playback.toggle}
      >
        {busy ? <Spinner size={18} /> : playback.playing ? <PauseIcon size={18} /> : showsRetry ? <RetryIcon size={18} /> : <Icon name="play" size={18} />}
      </button>
      <Waveform samples={metadata?.samples ?? []} progress={playback.progress} />
      {remaining !== null && (
        <span className="voice-time" data-testid="voice-time">
          {remaining}
        </span>
      )}
      <button
        type="button"
        className="voice-speed"
        aria-label={t("voice.speed-value", { rate: rateLabel(playback.rate, locale) })}
        title={t("voice.speed")}
        data-testid="voice-speed"
        onClick={playback.cycleRate}
      >
        {rateLabel(playback.rate, locale)}
      </button>
    </div>
  );
}
