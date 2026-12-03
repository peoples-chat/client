// SPDX-License-Identifier: AGPL-3.0-only
// Voice messages (#238). Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/VoiceMessageRecorder.swift (Failure),
// HoldToRecordChrome.swift, ComposerBar.swift, ConversationView.swift (the toasts) and MessageBubble.swift
// (MessageAudioAttachmentView), and whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift, Views/ComposerViews.swift
// (VoiceRecordingComposerView) and Views/MessageMediaViews.swift (the retry)
export const voice = {
  "voice-message": "Voice message",
  "sent-alone": "A voice message is sent on its own",
  "cancel-recording": "Cancel recording",
  "finish-recording": "Finish recording",
  recording: "Recording, {elapsed}",
  "recording-started": "Recording",
  "slide-to-cancel": "Slide to cancel",
  "permission-denied": "Microphone access is needed to record voice messages.",
  "start-failed": "Voice recording could not start.",
  "could-not-record": "Couldn't record audio",
  "could-not-add": "Couldn't add attachment",
  remove: "Remove attachment",
  play: "Play audio message",
  pause: "Pause audio message",
  sending: "Sending…",
  speed: "Playback speed",
  "speed-value": "Playback speed, {rate}",
  "retry-download": "Retry download",
} as const;
