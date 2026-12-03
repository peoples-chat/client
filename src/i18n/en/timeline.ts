// SPDX-License-Identifier: AGPL-3.0-only
// The timeline of a conversation. Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift,
// whitenoise-ios/whitenoise-ios/Conversation/ChatSurfacePresentation.swift and whitenoise-mac/whitenoise-mac/Views/UnreadMessagesDivider.swift
export const timeline = {
  connecting: "Connecting…",
  "disappear-after": "Messages disappear after {duration}",
  empty: "No messages yet",
  "empty-hint": "Send the first message to get started.",
  "jump-failed": "Couldn’t show the message",
  "load-failed": "Couldn't load conversation",
  "loading-newer": "Loading newer messages",
  "loading-older": "Loading older messages",
  messages: "Messages",
  "new-messages": "New messages",
  "original-unavailable": "Original message is no longer available",
  "render-failed": "Couldn’t show the messages",
  "row-failed": "This message can’t be shown",
  "scroll-down": "Scroll down",
  today: "Today",
  yesterday: "Yesterday",
} as const;
