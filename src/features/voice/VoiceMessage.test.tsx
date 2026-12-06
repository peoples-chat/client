// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the states of whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageAudioAttachmentView:
// sending, waiting, the labels) with the fake back end. Playing is in tests/browser/voice.spec.ts.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend } from "../../backend/fake";
import type { MediaPlace } from "../media/MediaAttachments";
import { ana, fakeReference } from "../media/fixtures";
import type { MediaItem } from "../media/rules";
import { VoiceMessage } from "./VoiceMessage";

afterEach(cleanup);

const place: MediaPlace = { scopeId: "scope", groupIdHex: "ab", open: () => {}, intent: { current: 0 } };

function item(target: MediaItem["target"]): MediaItem {
  return {
    id: "m:1",
    messageIdHex: "11".repeat(32),
    sender: ana,
    at: 0,
    timelineAt: 0,
    reference: fakeReference("voice-1.m4a", "audio/mp4"),
    target,
    name: "voice-1.m4a",
    kind: "audio",
    isGif: false,
  };
}

const shown = (target: MediaItem["target"]) =>
  render(
    <BackendProvider backend={createFakeBackend()}>
      <VoiceMessage item={item(target)} mine place={place} extent={236} />
    </BackendProvider>,
  );

describe("a voice message", () => {
  it("on its way says so and cannot be played", () => {
    shown(null);
    const play = screen.getByTestId("voice-play");
    expect(play.getAttribute("aria-label")).toBe("Sending…");
    expect(play).toHaveProperty("disabled", true);
    expect(screen.getByTestId("voice-message").dataset.state).toBe("sending");
  });

  it("not yet here offers Play, the standing waveform and the speed, and no time", () => {
    shown({ messageIdHex: "11".repeat(32), sourceMessageIdHex: "11".repeat(32), attachmentIndex: 0 });
    expect(screen.getByRole("button", { name: "Play audio message" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Playback speed, 1x" }).textContent).toBe("1x");
    expect(screen.getByTestId("voice-wave").children).toHaveLength(36);
    expect(screen.queryByTestId("voice-time")).toBeNull();
  });
});
