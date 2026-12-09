// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift and Components/ChatInviteBadge.swift,
// drawn as the rows of m-chats and d-chats; the pictures from whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ChatList.swift
// (applyChatRows: the picture MDK keeps for the row, else the address the presentation names). A chat somebody joined by an
// invite link says so and is marked "New" until opened: UI spec P0 card 5 (board 7.1.9), which White Noise has not.
import { useCallback, useEffect } from "react";
import { useActiveScopeId } from "../../app/context";
import { avatarStore, useAvatarSrc } from "../../backend/avatars";
import type { PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useOptionalBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { Avatar, Badge, Icon, Spinner, UnreadBadge } from "../../ui";
import { publicKeyOf } from "../conversation/messages/bech32";
import { joinedPreview, useJoinedChat } from "../invites/joined";
import { profileName, usableName } from "../people/identity";
import { nicknameOf, useNicknames } from "../profile/nicknames";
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
import { personName } from "./text";
import { useIsNoteToSelf } from "./useNoteToSelf";

export function ChatAvatar({ chat, size }: { chat: PresentedChatRow; size: number }) {
  const t = useT();
  const title = titleOf(chat, t);
  const src = useChatAvatarSrc(chat);
  const note = useIsNoteToSelf(chat);
  // The note to self has the bookmark (m-chats-first, 7.1.8), whatever picture another app gave the group.
  if (note) return <Avatar name={title} icon="bookmark" tone="green" size={size} />;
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

function RowBadge({ chat, fresh = false }: { chat: PresentedChatRow; fresh?: boolean }) {
  const t = useT();
  const badge = badgeOf(chat);
  // Somebody joined by an invite link and the chat was not opened yet (7.1.9). What they wrote counts first.
  if (!badge && fresh) {
    return (
      <span className="chat-row-new" data-testid="chat-row-new">
        <Badge text={t("invites.new")} />
      </span>
    );
  }
  if (!badge) return null;
  // The design's small label in place of the unread count (5.2.1), where White Noise has a +.
  if (badge.kind === "invitation") return <Badge text={t("chats.request")} emphasis="neutral" />;
  return <UnreadBadge count={badge.count} />;
}

/** What a row says. It is inside the button that opens the chat, whose name it is. */
export function ChatRow({ chat, context, busy }: { chat: PresentedChatRow; context: RowContext; busy: boolean }) {
  const { t, now, locale } = context;
  const { columns } = useLayout();
  // Its title and its hint are read once it is known to be the note to self.
  useIsNoteToSelf(chat);
  const status = statusOf(chat, t);
  const radio = useChatRadio(chat);
  const message = shownMessage(chat, now);
  const { pinned, muted, lastMessage } = chat.row;
  // m-chats-radio: the user's last message waits for a relay while there is none.
  const waits =
    radio.offline && lastMessage?.deliveryState === "pending" && lastMessage.sender === context.ownAccountIdHex;
  const joined = useJoinedChat(context.ownAccountIdHex, chat.row.groupIdHex);
  const joinedLine = joinedPreview(chat, joined, t);
  const preview: Preview = waits
    ? { prefix: null, text: t("radio.row-waits"), icon: "clock" }
    : joinedLine !== null
      ? { prefix: null, text: joinedLine, icon: null }
      : previewOf(chat, context);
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
            <span data-testid="row-preview-text">
              {preview.contact ? <ContactPreview npub={preview.contact} fallback={preview.text} /> : preview.text}
            </span>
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
          <RowBadge chat={chat} fresh={joined?.fresh} />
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

/**
 * "Contact: {name}" for a shared person, named as their card in the chat names them: the reader's nickname, else what this
 * device knows of their profile. Until then, or for a key that names nobody, "Contact".
 */
function ContactPreview({ npub, fallback }: { npub: string; fallback: string }) {
  const t = useT();
  const backend = useOptionalBackend();
  useNicknames();
  const load = useCallback(
    () => (backend ? unwrap(backend.commands.personProfile(npub)) : Promise.resolve(null)),
    [backend, npub],
  );
  const { state } = useLoad(load);
  const person = state.status === "ready" ? state.data : null;
  const name = personName(
    nicknameOf(publicKeyOf(npub)) ?? profileName(person?.profile) ?? usableName(person?.displayName),
  );
  return name ? t("chats.contact-named", { name }) : fallback;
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
