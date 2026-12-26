// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNAvatarPreview.swift (a chat's picture over its initials or
// icon) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ChatList.swift (applyChatRows: the picture MDK keeps for the
// row, else the address the presentation names). White Noise draws a group in the circle of a person; here a group is a stamp.
import { useEffect } from "react";
import { useActiveScopeId } from "../../app/context";
import { avatarStore, useAvatarSrc } from "../../backend/avatars";
import type { PresentedChatRow } from "../../backend/backend";
import { useOptionalBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Avatar } from "../../ui";
import { avatarSeedOf, isDirect, remotePictureOf, titleOf } from "./preview";
import { useIsNoteToSelf } from "./useNoteToSelf";

/** A chat's avatar at `size` (52 in the phone's list, 40 in the header, 28 in search): a round seal, or a group's stamp. */
export function ChatAvatar({ chat, size }: { chat: PresentedChatRow; size: number }) {
  const t = useT();
  const title = titleOf(chat, t);
  const src = useChatAvatarSrc(chat);
  // The note to self has the bookmark (m-chats-first, 7.1.8), whatever picture another app gave the group.
  if (useIsNoteToSelf(chat)) return <Avatar name={title} icon="bookmark" tone="green" size={size} />;
  const group = chat.row.conversationKind === "group";
  return <Avatar name={title} publicKey={group ? chat.row.groupIdHex : avatarSeedOf(chat)} group={group} size={size} src={src} />;
}

/** The picture of a chat that is on screen. That of a direct chat is the other person's, wherever else they are listed. */
function useChatAvatarSrc(chat: PresentedChatRow): string | null {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const { avatarAsset: asset } = chat;
  const pictureUrl = remotePictureOf(chat);
  const peerId = isDirect(chat) ? chat.presentation.peerId : null;
  useEffect(() => {
    if (backend && scopeId !== null && peerId) {
      avatarStore(backend, scopeId).notePerson(peerId, "directChat", { asset, pictureUrl });
    }
  }, [backend, scopeId, peerId, asset, pictureUrl]);
  return useAvatarSrc(scopeId, asset, pictureUrl);
}
