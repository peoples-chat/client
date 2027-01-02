// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationWindowIntent.swift
// What the reader wants of the window. The core runs its commands (conversation/navigation.rs).

/** Pixel offsets belong to the screen; these change which messages MDK keeps in the window. */
export type ViewportIntent = { type: "followingLatest" } | { type: "history"; messageIdHex: string | null };
