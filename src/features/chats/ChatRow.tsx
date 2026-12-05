// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift and Components/ChatInviteBadge.swift,
// drawn as the rows of m-chats and d-chats; the pictures from whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ChatList.swift
// (applyChatRows: the picture MDK keeps for the row, else the address the presentation names)
import { useEffect } from "react";
import { useActiveScopeId } from "../../app/context";
import { avatarStore, useAvatarSrc } from "../../backend/avatars";
import type { PresentedChatRow } from "../../backend/backend";
import { useOptionalBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { Avatar, Badge, Icon, Spinner, UnreadBadge } from "../../ui";
import { RadioMark, useChatRadio } from "../radio/marks";
import {
  avatarSeedOf,
  badgeOf,
  isDirect,
  type Preview,
  previewOf,
  remotePictureOf,
  type RowContext,
  shownMessage,
  statusOf,
  titleOf,
} from "./preview";
import { chatListTime } from "./relativeTime";

export function ChatAvatar({ chat, size }: { chat: PresentedChatRow; size: number }) {
  const t = useT();
  const title = titleOf(chat, t);
  const src = useChatAvatarSrc(chat);
  // Without a picture a group has the group's icon, as the design draws it; a person their initials.
  return chat.row.conversationKind === "group" ? (
    <Avatar name={title} icon="users" size={size} src={src} />
  ) : (
    <Avatar name={title} publicKey={avatarSeedOf(chat)} size={size} src={src} />
  );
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

function RowBadge({ chat }: { chat: PresentedChatRow }) {
  const t = useT();
  const badge = badgeOf(chat);
  if (!badge) return null;
  // The design's small label in place of the unread count (5.2.1), where White Noise has a +.
  if (badge.kind === "invitation") return <Badge text={t("chats.request")} emphasis="neutral" />;
  return <UnreadBadge count={badge.count} />;
}

/** What a row says. It is inside the button that opens the chat, whose name it is. */
export function ChatRow({ chat, context, busy }: { chat: PresentedChatRow; context: RowContext; busy: boolean }) {
  const { t, now, locale } = context;
  const { columns } = useLayout();
  const status = statusOf(chat, t);
  const radio = useChatRadio(chat);
  const message = shownMessage(chat, now);
  const { pinned, muted, lastMessage } = chat.row;
  // m-chats-radio: the user's last message waits for a relay while there is none.
  const waits =
    radio.offline && lastMessage?.deliveryState === "pending" && lastMessage.sender === context.ownAccountIdHex;
  const preview: Preview = waits ? { prefix: null, text: t("radio.row-waits"), icon: "clock" } : previewOf(chat, context);
  return (
    <>
      <ChatAvatar chat={chat} size={columns === 1 ? 52 : 48} />
      <span className="chat-row-text">
        <span className="chat-row-line">
          <span className="chat-row-title">{titleOf(chat, t)}</span>
          {status && (
            <span className="chat-row-mark">
              <Icon name={status.icon} size={15} label={status.label} />
            </span>
          )}
          <span className="chat-row-space" />
          {message && <span className="chat-row-time">{chatListTime(message.timelineAt, now, locale, t)}</span>}
        </span>
        <span className="chat-row-line">
          <span className="chat-row-preview">
            {preview.prefix !== null && <b>{preview.prefix}: </b>}
            {preview.icon && <Icon name={preview.icon} size={15} />}
            <span>{preview.text}</span>
          </span>
          {pinned && (
            <span className="chat-row-mark">
              <Icon name="pin" size={15} label={t("chats.pinned")} />
            </span>
          )}
          {muted && (
            <span className="chat-row-mark">
              <Icon name="bell-off" size={15} label={t("chats.muted")} />
            </span>
          )}
          {radio.marked && <RadioMark />}
          <RowBadge chat={chat} />
          {busy && (
            <span className="chat-row-mark" role="img" aria-label={t("chats.updating")}>
              <Spinner size={18} />
            </span>
          )}
        </span>
      </span>
    </>
  );
}

/** The row of the narrow list: the avatar and the badge. Its button is named by the title. */
export function CollapsedChatRow({ chat }: { chat: PresentedChatRow }) {
  return (
    <span className="chat-collapsed">
      <ChatAvatar chat={chat} size={48} />
      <span className="chat-collapsed-badge">
        <RowBadge chat={chat} />
      </span>
    </span>
  );
}
