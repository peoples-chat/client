// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupManagementPresentation.swift (the texts) and
// whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift (ComposerAvailabilityPresentation)
// What stands in place of the composer, or above it. Whether something can be written is the core's (`header.composer`).
import type { ComposerClosed } from "../../../backend/backend";
import type { ConversationState } from "../../../backend/conversation";
import type { MessageKey } from "../../../i18n";

export interface Availability {
  canSend: boolean;
  /** In place of the composer. */
  inactive: MessageKey | null;
  /** Above a composer with something in it that cannot be sent yet. */
  blocked: MessageKey | null;
}

const closedText: Record<ComposerClosed, MessageKey> = {
  ended: "composer.ended",
  ending: "composer.ending",
  leaving: "composer.leaving",
  rejoinRequired: "errors.rejoin-required",
  left: "composer.left",
  inactive: "composer.inactive",
};

const gettingReady: Availability = { canSend: false, inactive: null, blocked: "composer.getting-ready" };

/**
 * Null for an invitation, which is accepted or declined before anything can be written. A chat with as many messages on
 * their way as the core takes refuses the next one when it is sent (`GroupSendQueueFull`).
 */
export function availabilityOf(window: ConversationState | null): Availability | null {
  if (window === null) return gettingReady;
  const composer = window.header.composer;
  switch (composer.state) {
    case "invitation":
      return null;
    case "gettingReady":
      return gettingReady;
    case "closed":
      return { canSend: false, inactive: closedText[composer.reason], blocked: null };
    case "open":
      return { canSend: true, inactive: null, blocked: null };
  }
}
