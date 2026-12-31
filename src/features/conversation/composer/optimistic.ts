// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineStore.swift (the optimistic rows)
// What was sent shows at once as a row of the core's (conversation/outgoing.rs) until MDK's own row with the same token
// takes its place.
import { outgoingIdOf } from "../attach/outgoing";

/** A row of this device's that MDK does not have yet: a message on its way. Nothing is done to it but a retry or a discard. */
export const isLocalRow = (messageIdHex: string) => outgoingIdOf(messageIdHex) !== null;
