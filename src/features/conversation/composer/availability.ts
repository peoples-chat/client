// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (canSendMessages,
// inactiveGroupMessage, sendBlockedMessage), whitenoise-ios/whitenoise-ios/Group/GroupManagementPresentation.swift (the texts)
// and whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift (ComposerAvailabilityPresentation)
// Whether something can be written in a conversation, and what stands there if not.
import type { ConversationState } from "../../../backend/conversation";
import type { MessageKey } from "../../../i18n";

export interface Availability {
  canSend: boolean;
  /** In place of the composer. */
  inactive: MessageKey | null;
  /** Above a composer with something in it that cannot be sent yet. */
  blocked: MessageKey | null;
}

/** Null for an invitation, which is accepted or declined before anything can be written. */
export function availabilityOf(window: ConversationState | null, canStage = true): Availability | null {
  if (window === null) return { canSend: false, inactive: null, blocked: "composer.getting-ready" };
  const { header, pendingConfirmation } = window;
  const { canSend: allowed, participation } = header.capabilities;
  if (pendingConfirmation || participation === "pendingInvitation") return null;
  if (allowed && canStage) return { canSend: true, inactive: null, blocked: null };
  const inactive = canStage ? inactiveMessage(header) : "composer.waiting-for-pending";
  return { canSend: false, inactive, blocked: inactive === null ? "composer.getting-ready" : null };
}

function inactiveMessage({ capabilities: { participation }, lifecycle, disbanding, unrecoverable, epoch }: ConversationState["header"]): MessageKey | null {
  // Without the live state the lifecycle says nothing.
  if (participation === "disbanded" || (epoch !== null && lifecycle === "disbanded")) return "composer.ended";
  if (disbanding) return "composer.ending";
  if (participation === "leaving") return "composer.leaving";
  if (unrecoverable) return "errors.rejoin-required";
  if (participation === "left") return "composer.left";
  return participation === "active" ? null : "composer.inactive";
}
