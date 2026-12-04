// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a location. Wording from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerShareSheets.swift
// (LocationPickerView, LocationPickerModel), MessageBubble.swift (the card's "Location") and
// whitenoise-android/app/src/main/res/values/strings.xml (share_location_title, location_open_in_maps), in sentence case.
export const location = {
  /** The card in a message, and what a screen reader says for it. */
  card: "Location",
  /** Android's card: the whole card opens it. */
  "open-in-maps": "Open in maps",
  "open-failed": "Couldn’t open maps",
  /** The sheet before it is sent: White Noise's picker, without a map. */
  title: "Share location",
  finding: "Finding your location…",
  send: "Send this location",
  denied: "Location access is unavailable.",
  unavailable: "Your current location could not be found.",
  "try-again": "Try again",
} as const;
