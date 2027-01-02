// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift (previewPresentation),
// SelectedChatPresentation.swift, ChatDeparturePresentation.swift, ChatRowStatusPresentation.swift and
// ChatPreviewRetention.swift in the same folder, Core/MessagePreview.swift (the chat list's previews), with
// ChatsListViewModel.swift (Item.init: a blocked peer's preview) and Core/BlockedUsersModel.swift (showsBlockedPeerPreview).
// What a row says, in words, from what the core says of it (`PresentedChatRow`: title, status, badge, saying).
import type {
  Attachments,
  ChatListMessagePreview,
  PresentedChatRow,
  PreviewContent,
  RowStatus,
} from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import type { IconName } from "../../ui";
import { groupSystemText } from "./groupSystem";
import { previewLine } from "./text";

export interface RowContext {
  /** The active account's. */
  ownAccountIdHex: string | null;
  now: Date;
  locale: string;
  t: Translate;
  /** The account's block list, in lower case. */
  blockedAccountIds: ReadonlySet<string>;
}

/** The chat is over, on its way out, or an invitation: its preview says so in place of a message. */
export const departed = ({ saying }: PresentedChatRow) =>
  saying.type === "leaving" || saying.type === "left" || saying.type === "removed" || saying.type === "request";

const statusLooks: Record<RowStatus, { icon: IconName; label: MessageKey }> = {
  disbanding: { icon: "clock", label: "chats.status-disbanding" },
  disbanded: { icon: "block", label: "chats.status-disbanded" },
  leaving: { icon: "clock", label: "chats.status-leaving" },
  left: { icon: "arrow-up-right", label: "chats.status-left" },
  removed: { icon: "arrow-up-right", label: "chats.status-removed" },
};

/** The state beside the title, with its name for a screen reader. */
export function statusOf({ status }: PresentedChatRow, t: Translate): { icon: IconName; label: string } | null {
  if (status === null) return null;
  const { icon, label } = statusLooks[status];
  return { icon, label: t(label) };
}

export const isDirect = ({ row }: PresentedChatRow) => row.conversationKind === "direct";

export function titleOf({ title }: PresentedChatRow, t: Translate): string {
  switch (title.type) {
    case "nickname":
    case "named":
      return title.name;
    // Stored in English; shown in the reader's language (#395).
    case "noteToSelf":
      return t("chats.note-to-self");
    case "unknownUser":
      return t("chats.unknown-user");
    case "unnamedGroup":
      return t("chats.unnamed-group");
    case "unavailable":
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
export const expiryOf = ({ expiresAtMs }: PresentedChatRow): number | null => expiresAtMs;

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
  /** What `text` starts with when it is a draft: "Draft:". */
  draft?: string;
  /** The person a shared contact is, as `npub`: the row names them once their profile is read, else says `text`. */
  contact?: string;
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
  const { t, now } = context;
  const { saying } = chat;
  switch (saying.type) {
    case "leaving":
      return plain(t("chats.status-leaving"));
    case "left":
      return plain(t("chats.you-left"));
    case "removed":
      return plain(t("chats.you-were-removed"));
    case "request":
      // The design's request row (5.2.1): who it is from is the row's title, for a person as for a group.
      return plain(t("chats.request-preview"));
    case "draft": {
      const text = saying.text ?? attachmentLabel(saying.attachments, t) ?? "";
      return { ...plain(t("chats.draft", { text })), draft: t("chats.draft", { text: "" }).trimEnd() };
    }
  }
  if (isExpired(chat, now)) return plain(t("chats.message-expired"));
  if (saying.type === "empty") return plain(t(chat.noteToSelf ? "chats.note-to-self-empty" : "chats.no-messages"));

  const { from, content, attachments } = saying;
  const blocked = showsBlockedPeer(chat, context.blockedAccountIds);
  const shared = blocked ? null : content.type === "location" || content.type === "contact" ? content : null;
  const text = blocked
    ? t("safety.you-blocked")
    : shared
      ? t(shared.type === "location" ? "chats.location" : "chats.contact")
      : (previewLine(messageText(content, context)) ?? "");
  if (content.type === "groupSystem") return plain(text || t("chats.membership-updated"));
  const icon = shared ? (shared.type === "location" ? "location" : "user") : text && !blocked ? attachmentIcon(attachments) : null;
  const contact = shared?.type === "contact" ? { contact: shared.npub } : {};
  if (from.type === "you") return text ? { prefix: t("chats.you"), text, icon, ...contact } : plain(t("chats.you-sent"));
  if (from.type === "member" && text) return { prefix: from.name, text, icon, ...contact };
  return { prefix: null, text: text || t("chats.new-message"), icon, ...contact };
}

function messageText(content: PreviewContent, context: RowContext): string {
  const { t } = context;
  switch (content.type) {
    case "deleted":
      return t(content.byAdmin ? "chats.deleted-by-admin" : "chats.deleted");
    // The content of a kind the app cannot show is not text.
    case "unsupported":
      return t("chats.unsupported");
    case "sticker":
      return t("chats.sticker");
    case "noText":
      return attachmentLabel(content.attachments, t) ?? t("chats.new-message");
    case "groupSystem":
      return content.event ? (groupSystemText(content.event, content.sender, context) ?? "") : "";
    case "agent":
      return content.text ?? "";
    case "poll":
      return content.question ? t("chats.poll-named", { question: content.question }) : t("chats.poll");
    case "gif":
      return t("media.gif-from-giphy");
    case "text":
      return content.text ?? "";
    case "location":
    case "contact":
      return "";
  }
}

function attachmentLabel(attachments: Attachments | null, t: Translate): string | null {
  if (!attachments) return null;
  const { kind, count } = attachments;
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

function attachmentIcon(attachments: Attachments | null): IconName | null {
  if (!attachments) return null;
  const { kind } = attachments;
  if (kind === "photo") return "picture";
  if (kind === "video") return "video";
  return kind === "audio" ? "mic" : "file";
}
