// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift (previewPresentation),
// SelectedChatPresentation.swift, ChatDeparturePresentation.swift, ChatRowStatusPresentation.swift and
// ChatPreviewRetention.swift in the same folder, Core/MessagePreview.swift (the chat list's previews) and
// Core/AgentEventPresentation.swift (previewText), with ChatsListViewModel.swift (Item.init: a blocked peer's preview) and
// Core/BlockedUsersModel.swift (showsBlockedPeerPreview)
// What a row says, from what MDK selected for it.
import type { ChatListMessagePreview, PresentedChatRow } from "../../backend/backend";
import type { Translate } from "../../i18n";
import type { IconName } from "../../ui";
import { isRemoteGifText } from "../media/giphy";
import { nicknameOf } from "../profile/nicknames";
import { groupSystemText } from "./groupSystem";
import { groupName, personName, previewLine, singleLine } from "./text";

export interface RowContext {
  /** The active account's. */
  ownAccountIdHex: string | null;
  now: Date;
  locale: string;
  t: Translate;
  /** The account's block list, in lower case. */
  blockedAccountIds: ReadonlySet<string>;
}

const kinds = { chat: 9, comment: 1111, poll: 1068, agentActivity: 1201, agentOperation: 1202, groupSystem: 1210 };
/** A preview has no tags, so a deletion, reaction or edit (5, 7, 1009) counts as one without its target. */
const knownKinds: readonly number[] = [5, 7, 1009, ...Object.values(kinds)];

/** White Noise reads no more of a structured message. */
const maxJsonBytes = 64 * 1024;

export type Departure = "leaving" | "left" | "removed" | "deviceRemoved" | "pendingInvite";

/** An ended membership counts before a request to leave that has not resolved, and before an invitation. */
export function departureOf({ row }: PresentedChatRow): Departure | null {
  if (row.selfMembership !== "member") return row.selfMembership;
  if (row.leaveRequestPending) return "leaving";
  return row.pendingConfirmation ? "pendingInvite" : null;
}

export type RowBadge = { kind: "invitation" } | { kind: "unread"; count: number };

export function badgeOf({ row }: PresentedChatRow): RowBadge | null {
  if (row.pendingConfirmation) return { kind: "invitation" };
  if (row.hasUnread || row.manuallyMarkedUnread) return { kind: "unread", count: row.unreadCount };
  return null;
}

/** The state beside the title, with its name for a screen reader. */
export function statusOf(chat: PresentedChatRow, t: Translate): { icon: IconName; label: string } | null {
  if (chat.row.disbanding) return { icon: "clock", label: t("chats.status-disbanding") };
  if (chat.row.lifecycleState === "disbanded") return { icon: "block", label: t("chats.status-disbanded") };
  switch (departureOf(chat)) {
    case "leaving":
      return { icon: "clock", label: t("chats.status-leaving") };
    case "left":
      return { icon: "arrow-up-right", label: t("chats.status-left") };
    case "removed":
    case "deviceRemoved":
      return { icon: "arrow-up-right", label: t("chats.status-removed") };
    default:
      return null;
  }
}

export const isDirect = ({ row }: PresentedChatRow) => row.conversationKind === "direct";

/** A chat that is called by the other person's name is called by their nickname. */
const nicknamed = ({ presentation: { titleSource, peerId } }: PresentedChatRow) =>
  titleSource === "peerProfile" || titleSource === "peerFallback" ? nicknameOf(peerId) : null;

export function titleOf(chat: PresentedChatRow, t: Translate): string {
  const { title, titleSource } = chat.presentation;
  const nickname = nicknamed(chat);
  if (nickname !== null) return nickname;
  switch (title.type) {
    case "literal":
      if (titleSource === "peerFallback") return t("chats.unknown-user");
      return groupName(title.text) ?? t("chats.unnamed-group");
    case "unnamedGroup":
      return t("chats.unnamed-group");
    case "unavailableConversation":
      return t("chats.unavailable-conversation");
  }
}

/** What picks the avatar's colour: the person's, so that it is the same wherever they are shown. */
export function avatarSeedOf({ presentation }: PresentedChatRow): string {
  const { avatar, avatarSource, peerId } = presentation;
  if ((avatarSource === "peerProfile" || avatarSource === "peerFallback") && peerId) return peerId;
  return avatar.type === "placeholder" ? avatar.stableSeed : avatar.cacheKey;
}

/** The address the chat's picture came from, when MDK selected one. Only Rust fetches from it. */
export function remotePictureOf({ presentation: { avatar } }: PresentedChatRow): string | null {
  return avatar.type === "remoteImage" ? avatar.url : null;
}

/** When the preview may no longer be shown, in milliseconds. */
export function expiryOf({ row }: PresentedChatRow): number | null {
  const message = row.lastMessage;
  if (!message?.retentionSeconds || typeof message.retentionExpiresAt !== "number") return null;
  return message.retentionExpiresAt * 1000;
}

const isExpired = (chat: PresentedChatRow, now: Date) => {
  const expiry = expiryOf(chat);
  return expiry !== null && expiry <= now.getTime();
};

/** The message whose time the row shows. */
export function shownMessage(chat: PresentedChatRow, now: Date): ChatListMessagePreview | null {
  return isExpired(chat, now) ? null : (chat.row.lastMessage ?? null);
}

export interface Preview {
  /** Who says it, in a group. */
  prefix: string | null;
  text: string;
  icon: IconName | null;
}

const plain = (text: string): Preview => ({ prefix: null, text, icon: null });

/**
 * A direct chat with somebody the user blocked says so in place of their last message: the chat list is the one place
 * their words would still be shown. A group's row stays the group's.
 */
export function showsBlockedPeer({ row, presentation }: PresentedChatRow, blocked: ReadonlySet<string>): boolean {
  const peer = presentation.peerId?.toLowerCase();
  return row.conversationKind === "direct" && !!peer && blocked.has(peer);
}

export function previewOf(chat: PresentedChatRow, context: RowContext): Preview {
  const { t, now, ownAccountIdHex } = context;
  const { row, preview } = chat;
  switch (departureOf(chat)) {
    case "leaving":
      return plain(t("chats.status-leaving"));
    case "left":
      return plain(t("chats.you-left"));
    case "removed":
    case "deviceRemoved":
      return plain(t("chats.you-were-removed"));
    case "pendingInvite":
      if (preview.type === "invitation") return plain(t("chats.invited-by", { name: inviter(chat, t) }));
  }
  if (preview.type === "draft") {
    const { draft } = preview;
    const text = previewLine(draft.text) ?? attachmentLabel(draft.attachmentKind, draft.attachmentCount, t);
    if (text) return plain(t("chats.draft", { text }));
  }
  if (isExpired(chat, now)) return plain(t("chats.message-expired"));
  const message = row.lastMessage;
  if (preview.type === "empty" || !message) return plain(t("chats.no-messages"));

  const blocked = showsBlockedPeer(chat, context.blockedAccountIds);
  const text = blocked ? t("safety.you-blocked") : (previewLine(messageText(message, context)) ?? "");
  if (message.kind === kinds.groupSystem) return plain(text || t("chats.membership-updated"));
  const icon = text && !blocked ? attachmentIcon(message) : null;
  if (message.sender === ownAccountIdHex) {
    return text ? { prefix: t("chats.you"), text, icon } : plain(t("chats.you-sent"));
  }
  if (row.conversationKind === "group" && text) {
    return { prefix: nicknameOf(message.sender) ?? personName(message.senderDisplayName), text, icon };
  }
  return { prefix: null, text: text || t("chats.new-message"), icon };
}

/** MDK's row does not say who invited; in a direct chat it is the other person. */
function inviter(chat: PresentedChatRow, t: Translate): string {
  const { title, titleSource } = chat.presentation;
  const name = isDirect(chat) && titleSource !== "peerFallback" && title.type === "literal" ? title.text : null;
  return (isDirect(chat) ? nicknamed(chat) : null) ?? personName(name) ?? t("chats.someone");
}

function messageText(message: ChatListMessagePreview, context: RowContext): string {
  const { t } = context;
  if (message.deleted) return t(message.deletionSource === "admin" ? "chats.deleted-by-admin" : "chats.deleted");
  // The content of a kind the app cannot show is not text.
  if (!knownKinds.includes(message.kind)) return t("chats.unsupported");
  if (message.sticker && message.plaintext === "") return t("chats.sticker");
  if (message.plaintext === "") {
    return attachmentLabel(message.attachmentKind, message.attachmentCount, t) ?? t("chats.new-message");
  }
  switch (message.kind) {
    case kinds.groupSystem:
      return message.groupSystem ? (groupSystemText(message.groupSystem, message.sender, context) ?? "") : "";
    case kinds.agentActivity:
    case kinds.agentOperation:
      return agentText(message.plaintext);
    case kinds.poll: {
      const question = singleLine(message.plaintext, 1024);
      return question ? t("chats.poll-named", { question }) : t("chats.poll");
    }
    default:
      return isRemoteGifText(message.plaintext) ? t("media.gif-from-giphy") : message.plaintext;
  }
}

/** The text of an agent's progress message, which is JSON. */
function agentText(plaintext: string): string {
  if (new TextEncoder().encode(plaintext).length > maxJsonBytes) return "";
  let payload: unknown;
  try {
    payload = JSON.parse(plaintext);
  } catch {
    return "";
  }
  if (typeof payload !== "object" || payload === null) return "";
  const { text, preview } = payload as Record<string, unknown>;
  const line = (value: unknown) => (typeof value === "string" ? previewLine(value) : null);
  return line(text) ?? line(preview) ?? "";
}

type AttachmentKind = ChatListMessagePreview["attachmentKind"];

function attachmentLabel(kind: AttachmentKind, count: number, t: Translate): string | null {
  if (!kind && count === 0) return null;
  if (count > 1) {
    if (kind === "photo") return t("chats.photos", { count });
    if (kind === "video") return t("chats.videos", { count });
    return t(kind === "mixed" ? "chats.media-files" : "chats.files", { count });
  }
  if (kind === "photo") return t("chats.photo");
  if (kind === "video") return t("chats.video");
  // The design's word. MDK's row does not tell a recording from an audio file, so both are called so.
  return t(kind === "audio" ? "chats.voice-message" : "chats.file");
}

function attachmentIcon({ deleted, attachmentKind, attachmentCount }: ChatListMessagePreview): IconName | null {
  if (deleted || (!attachmentKind && attachmentCount === 0)) return null;
  if (attachmentKind === "photo") return "picture";
  if (attachmentKind === "video") return "video";
  return attachmentKind === "audio" ? "mic" : "file";
}
