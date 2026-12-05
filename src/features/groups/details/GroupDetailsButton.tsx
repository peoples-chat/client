// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the header that pushes
// GroupDetailsView, of a group and of a chat of two), drawn as the Group details button of d-group and the Chat details
// button of d-details
// Opens a chat's details from its conversation's header.
import { useApp } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { IconButton } from "../../../ui";
import { isDirect } from "../../chats/preview";

export function GroupDetailsButton({ chat }: { chat: PresentedChatRow | undefined }) {
  const t = useT();
  const { navigation } = useApp();
  if (!chat) return null;
  const direct = isDirect(chat);
  return (
    <IconButton
      icon="info"
      label={t(direct ? "chatDetails.open" : "groupDetails.open")}
      data-testid={direct ? "open-chat-details" : "open-group-details"}
      onClick={() => navigation.setDetails(true)}
    />
  );
}
