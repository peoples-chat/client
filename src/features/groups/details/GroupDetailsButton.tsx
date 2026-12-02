// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the header that pushes
// GroupDetailsView), drawn as the Group details button of d-group
// Opens a group's details from its conversation's header. A direct chat has none here.
import { useApp } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { IconButton } from "../../../ui";
import { isDirect } from "../../chats/preview";

export function GroupDetailsButton({ chat }: { chat: PresentedChatRow | undefined }) {
  const t = useT();
  const { navigation } = useApp();
  if (!chat || isDirect(chat)) return null;
  return (
    <IconButton
      icon="info"
      label={t("groupDetails.open")}
      data-testid="open-group-details"
      onClick={() => navigation.setDetails(true)}
    />
  );
}
