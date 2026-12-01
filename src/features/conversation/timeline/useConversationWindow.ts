// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the view model's lifetime)
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useBackend } from "../../../backend/context";
import { type ConversationWindow, type ConversationWindowState, createConversationWindow } from "./conversationWindow";

export interface OpenConversation {
  conversation: ConversationWindow;
  state: ConversationWindowState;
}

/**
 * The window of a conversation, open while the component is shown. The header, the timeline and the composer of one screen
 * share it.
 */
export function useConversationWindow({
  scopeId,
  groupIdHex,
  messageIdHex = null,
}: {
  scopeId: string;
  groupIdHex: string;
  messageIdHex?: string | null;
}): OpenConversation {
  const backend = useBackend();
  const conversation = useMemo(
    () => createConversationWindow({ backend, scopeId, groupIdHex, messageIdHex }),
    [backend, scopeId, groupIdHex, messageIdHex],
  );
  useEffect(() => conversation.start(), [conversation]);
  return { conversation, state: useSyncExternalStore(conversation.subscribe, conversation.state) };
}
