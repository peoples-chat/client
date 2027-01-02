// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (through the core's chats/list/saying.rs): whitenoise-ios/whitenoise-ios/Chats/ChatRow.swift
// (previewPresentation), SelectedChatPresentation.swift, ChatDeparturePresentation.swift, ChatRowStatusPresentation.swift
// and Core/MessagePreview.swift.
// The fake's copy of what the core says of a chat row: its title, state, badge and preview, as kinds.
import { sharedContact } from "../../features/conversation/contact/rules";
import { parseLocation } from "../../features/location/location";
import { isRemoteGifText } from "../../features/media/giphy";
import { groupName, personName, previewLine, singleLine } from "../../features/chats/text";
import type {
  Attachments,
  ChatListMessagePreview,
  ChatListRow,
  ChatTitle,
  PresentedChatRow,
  PreviewContent,
  PreviewSender,
  RowBadge,
  RowSaying,
  RowStatus,
} from "../backend";

/** What the account calls people, by lowercase id, and which account it is. */
export interface RowNames {
  own: string | null;
  nicknames: Readonly<Record<string, string>>;
}

export const nobody: RowNames = { own: null, nicknames: {} };

const kinds = { chat: 9, comment: 1111, poll: 1068, agentActivity: 1201, agentOperation: 1202, groupSystem: 1210 };
/** A preview has no tags, so a deletion, reaction or edit (5, 7, 1009) counts as one without its target. */
const knownKinds: readonly number[] = [5, 7, 1009, ...Object.values(kinds)];
const maxJsonBytes = 64 * 1024;

const nickname = (names: RowNames, id: string | null | undefined) => (id ? (names.nicknames[id.toLowerCase()] ?? null) : null);

type Departure = "leaving" | "left" | "removed" | "pendingInvite";

function departureOf(row: ChatListRow): Departure | null {
  if (row.selfMembership === "left") return "left";
  if (row.selfMembership !== "member") return "removed";
  if (row.leaveRequestPending) return "leaving";
  return row.pendingConfirmation ? "pendingInvite" : null;
}

function statusOf(row: ChatListRow): RowStatus | null {
  if (row.disbanding) return "disbanding";
  if (row.lifecycleState === "disbanded") return "disbanded";
  const departure = departureOf(row);
  return departure === "pendingInvite" ? null : departure;
}

function badgeOf(row: ChatListRow): RowBadge | null {
  if (row.pendingConfirmation) return { type: "invitation" };
  return row.hasUnread || row.manuallyMarkedUnread ? { type: "unread", count: row.unreadCount } : null;
}

function titleOf(
  { title, titleSource, peerId }: PresentedChatRow["presentation"],
  noteToSelf: boolean,
  names: RowNames,
): ChatTitle {
  const byPeer = titleSource === "peerProfile" || titleSource === "peerFallback";
  const name = byPeer ? nickname(names, peerId) : null;
  if (name !== null) return { type: "nickname", name };
  if (noteToSelf) return { type: "noteToSelf" };
  switch (title.type) {
    case "literal": {
      if (titleSource === "peerFallback") return { type: "unknownUser" };
      const shown = groupName(title.text);
      return shown === null ? { type: "unnamedGroup" } : { type: "named", name: shown };
    }
    case "unnamedGroup":
      return { type: "unnamedGroup" };
    case "unavailableConversation":
      return { type: "unavailable" };
  }
}

const attachmentsOf = (kind: Attachments["kind"], count: number): Attachments | null =>
  kind || count > 0 ? { kind, count } : null;

function sayingOf({ row, preview }: Shown, names: RowNames): RowSaying {
  const departure = departureOf(row);
  if (departure !== null) return { type: departure === "pendingInvite" ? "request" : departure };
  if (preview.type === "draft") {
    const { draft } = preview;
    const text = previewLine(draft.text);
    const attachments = attachmentsOf(draft.attachmentKind, draft.attachmentCount);
    if (text || attachments) return { type: "draft", text, attachments };
  }
  const message = row.lastMessage;
  if (!message || preview.type === "empty") return { type: "empty" };
  const own = names.own !== null && message.sender.toLowerCase() === names.own;
  const from: PreviewSender = own
    ? { type: "you" }
    : row.conversationKind === "group"
      ? { type: "member", name: nickname(names, message.sender) ?? personName(message.senderDisplayName) }
      : { type: "peer" };
  const attachments = message.deleted ? null : attachmentsOf(message.attachmentKind, message.attachmentCount);
  return { type: "message", from, content: contentOf(message), attachments };
}

function contentOf(message: ChatListMessagePreview): PreviewContent {
  const shared = !message.deleted && message.kind === kinds.chat && !message.sticker && message.attachmentCount === 0;
  if (shared && parseLocation(message.plaintext)) return { type: "location" };
  const npub = shared ? sharedContact(message.plaintext) : null;
  if (npub) return { type: "contact", npub };
  if (message.deleted) return { type: "deleted", byAdmin: message.deletionSource === "admin" };
  if (!knownKinds.includes(message.kind)) return { type: "unsupported" };
  if (message.kind === kinds.groupSystem) return { type: "groupSystem", event: message.groupSystem, sender: message.sender };
  if (message.plaintext === "") {
    if (message.sticker) return { type: "sticker" };
    return { type: "noText", attachments: attachmentsOf(message.attachmentKind, message.attachmentCount) };
  }
  switch (message.kind) {
    case kinds.agentActivity:
    case kinds.agentOperation:
      return { type: "agent", text: agentText(message.plaintext) };
    case kinds.poll:
      return { type: "poll", question: singleLine(message.plaintext, 1024) };
    default:
      return isRemoteGifText(message.plaintext) ? { type: "gif" } : { type: "text", text: previewLine(message.plaintext) };
  }
}

function agentText(plaintext: string): string | null {
  if (new TextEncoder().encode(plaintext).length > maxJsonBytes) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const { text, preview } = payload as Record<string, unknown>;
  const line = (value: unknown) => (typeof value === "string" ? previewLine(value) : null);
  return line(text) ?? line(preview);
}

/** When the last message may no longer be shown. */
function expiryOf({ lastMessage }: ChatListRow): number | null {
  if (!lastMessage?.retentionSeconds || typeof lastMessage.retentionExpiresAt !== "number") return null;
  return lastMessage.retentionExpiresAt * 1000;
}

/** What the core says of a row from. */
type Shown = Pick<PresentedChatRow, "row" | "preview" | "presentation" | "noteToSelf">;

/** What the core says of `chat`, as `names` name people. */
export function saidOf(chat: Shown, names: RowNames): Pick<PresentedChatRow, "title" | "status" | "badge" | "saying" | "expiresAtMs"> {
  return {
    title: titleOf(chat.presentation, chat.noteToSelf, names),
    status: statusOf(chat.row),
    badge: badgeOf(chat.row),
    saying: sayingOf(chat, names),
    expiresAtMs: expiryOf(chat.row),
  };
}
