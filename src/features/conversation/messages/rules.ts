// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageSemantics.swift, AgentEventPresentation.swift and
// MessagePreview.swift, and in Conversation/: MessageOwnership.swift, TimelineStore.swift (durableRowStatus,
// visibleTimelineItem, replyPreview), TimelineItem.swift (showsFooter), ChatSurfacePresentation.swift
// (SingleEmojiMessagePresentation), UnsupportedEventPresentation.swift and MessageBubble.swift (MessageBodyCollapsePresentation,
// TranscriptMessagePreview)
// What a message is and what its bubble says, without a screen.
import type {
  ConversationIdentity,
  ConversationMessage,
  TimelineMessageRecord,
  TimelineReplyPreview,
} from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import type { IconName } from "../../../ui";
import { groupSystemText } from "../../chats/groupSystem";
import { personName, singleLine } from "../../chats/text";
import { isRemoteGifText } from "../../media/giphy";
import { nicknameOf } from "../../profile/nicknames";
import type { ClusterPosition } from "../timeline/clusters";
import { publicKeyOf } from "./bech32";
import { buildMarkdown, type BuildContext, type MentionName, textFields } from "./markdown";
import { graphemePrefix, maxMessageLength, messageBody, scalarBudget, scalarPrefix, textRun } from "./sanitize";

type Identities = ReadonlyMap<string, ConversationIdentity>;

export type MessageKind =
  | "chat"
  | "poll"
  | "agentActivity"
  | "agentOperation"
  | "groupSystem"
  /** A call signal: the line of a call that is over, or nothing (#997). */
  | "call"
  | "unsupported"
  /** A reaction, deletion or edit: it is in another message. */
  | "control";

export const kinds = {
  chat: 9,
  comment: 1111,
  poll: 1068,
  agentActivity: 1201,
  agentOperation: 1202,
  groupSystem: 1210,
  /** Pika's call signal (docs/calls.md). */
  call: 10,
};

/**
 * A comment of another app is not a message of a thread. A window has no tags of one, but MDK parses the text of a thread
 * message only.
 */
export function messageKind({
  kind,
  thread,
  contentTokens,
}: Pick<TimelineMessageRecord, "kind" | "thread" | "contentTokens">): MessageKind {
  switch (kind) {
    case kinds.chat:
      return "chat";
    case kinds.comment:
      return thread !== null || contentTokens.blocks.length > 0 ? "chat" : "unsupported";
    case kinds.poll:
      return "poll";
    case kinds.agentActivity:
      return "agentActivity";
    case kinds.agentOperation:
      return "agentOperation";
    case kinds.groupSystem:
      return "groupSystem";
    case kinds.call:
      return "call";
    case 5:
    case 7:
    case 1009:
      return "control";
    default:
      return "unsupported";
  }
}

/** Also what another device of the account sent, which MDK records as received. */
export function isMine({ direction, sender }: Pick<TimelineMessageRecord, "direction" | "sender">, own: string | null) {
  return direction === "sent" || (own !== null && sender.toLowerCase() === own.toLowerCase());
}

export type DeliveryState = "received" | "sending" | "sent" | "failed";

export function deliveryState(row: TimelineMessageRecord, own: string | null): DeliveryState {
  const invalidated = row.invalidationStatus !== null;
  // Another device sent it, so it is not pending here.
  if (row.direction !== "sent") return isMine(row, own) && !invalidated ? "sent" : "received";
  if (invalidated) return "failed";
  return row.sourceMessageIdHex === null && !row.recipientConfirmed ? "sending" : "sent";
}

/**
 * The user's newest message in what is shown, which says in a word how it went (UI spec U10, decision 56): a text or a poll
 * of theirs, from this device or another, that is not deleted. `null` while newer messages are still to load.
 */
export function newestOwnMessage(
  messages: readonly Pick<ConversationMessage, "timeline">[],
  own: string | null,
  hasMoreAfter: boolean,
): string | null {
  if (hasMoreAfter) return null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]?.timeline;
    if (!row) continue;
    const kind = messageKind(row);
    if ((kind === "chat" || kind === "poll") && !row.deleted && isMine(row, own)) return row.messageIdHex;
  }
  return null;
}

/** The time is below the last message of a run, and below one there is something to say of. */
export function showsFooter(row: TimelineMessageRecord, state: DeliveryState, { endsCluster }: ClusterPosition): boolean {
  return (
    endsCluster || row.deleted || row.edit !== null || row.hasReports || state === "sending" || state === "failed"
  );
}

export function nameOf(accountIdHex: string, identities: Identities, t: Translate): string {
  const name = nicknameOf(accountIdHex) ?? personName(identities.get(accountIdHex)?.displayName);
  // A key is not a name, whoever says so.
  return name === null || /^[0-9a-f]{64}$/i.test(name) ? t("chats.unknown-user") : name;
}

export function mentionNames(identities: Identities): MentionName {
  return ({ bech32 }) => {
    const id = publicKeyOf(bech32);
    const identity = id === null ? undefined : identities.get(id);
    return nicknameOf(id) ?? (identity?.hasCachedProfile ? personName(identity.displayName) : null);
  };
}

/** The line of a change of the group. `null`: nothing that MDK vouches for. */
export function systemText(
  { timeline }: ConversationMessage,
  identities: Identities,
  naming: { ownAccountIdHex: string | null; locale: string; t: Translate },
): string | null {
  const event = timeline.groupSystem;
  if (!event) return null;
  const actor = event.actorAccountIdHex ?? timeline.sender;
  const known = (id: string | null, name: string | null) =>
    nicknameOf(id) ?? personName(name) ?? (id === null ? null : (identities.get(id.toLowerCase())?.displayName ?? null));
  return groupSystemText(
    {
      ...event,
      actorAccountIdHex: actor,
      actorDisplayName: known(actor, event.actorDisplayName),
      subjectDisplayName: known(event.subjectAccountIdHex, event.subjectDisplayName),
    },
    timeline.sender,
    naming,
  );
}

const systemIcons: Record<string, IconName> = {
  member_added: "user-plus",
  member_removed: "user",
  member_left: "user",
  admin_added: "shield",
  admin_removed: "shield",
  group_renamed: "pencil",
  group_avatar_changed: "picture",
  disappearing_timer_changed: "timer",
};

export const systemIcon = (systemType: string): IconName => systemIcons[systemType.trim()] ?? "info";

// Agents

/** White Noise reads no more of a structured message. */
const maxJsonBytes = 64 * 1024;

export interface AgentEvent {
  text: string;
  status: string | null;
  icon: IconName;
  /** The icon says the status. */
  statusInIcon: boolean;
}

export function agentEvent(row: Pick<TimelineMessageRecord, "kind" | "plaintext">, t: Translate): AgentEvent | null {
  if (new TextEncoder().encode(row.plaintext).length > maxJsonBytes) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(row.plaintext);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const fields = payload as Record<string, unknown>;
  const field = (name: string) => (typeof fields[name] === "string" ? fields[name] : null);
  const normal = (name: string) => field(name)?.trim().toLowerCase() || null;
  const text = singleLine(field("text"), 140) ?? singleLine(field("preview"), 140);
  if (text === null) return null;
  return row.kind === kinds.agentActivity
    ? { text, ...activity(normal("status"), t) }
    : { text, ...operation(normal("name"), normal("event_type")) };
}

const words = (raw: string) => raw.replaceAll("_", " ");
const capitalized = (raw: string) => words(raw).replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());

function activity(status: string | null, t: Translate): Omit<AgentEvent, "text"> {
  switch (status) {
    case "thinking":
      return { status: t("messages.agent-thinking"), icon: "more", statusInIcon: true };
    case "running":
    case "started":
    case "in_progress":
      return { status: singleLine(capitalized(status), 80), icon: "clock", statusInIcon: true };
    case "done":
    case "completed":
    case "finished":
      return { status: t("messages.agent-done"), icon: "tick", statusInIcon: true };
    default:
      return { status: status && singleLine(capitalized(status), 80), icon: "chevron-right", statusInIcon: false };
  }
}

const operationIcons: Record<string, IconName> = {
  tool_call: "sliders",
  approval: "shield",
  hook: "link",
  handoff: "forward",
  delivery: "arrow-up-right",
};

function operation(name: string | null, eventType: string | null): Omit<AgentEvent, "text"> {
  return {
    status: name ? singleLine(words(name), 80) : eventType && singleLine(capitalized(eventType), 80),
    icon: (eventType && operationIcons[eventType]) || "sliders",
    statusInIcon: false,
  };
}

// Events of other apps

export interface UnsupportedEvent {
  kind: number;
  title: string | null;
  summary: string | null;
}

export function unsupportedEvent({ kind, tags }: Pick<TimelineMessageRecord, "kind" | "tags">): UnsupportedEvent {
  const first = (name: string) => tags.find(({ values }) => values[0] === name && values.length > 1)?.values[1] ?? null;
  return {
    kind,
    title: singleLine(first("subject") ?? first("title"), 120),
    summary: singleLine(first("alt"), 280),
  };
}

/** The event as Nostr writes it, a tag on each line. It is not signed. */
export function eventJson(row: TimelineMessageRecord): string {
  const text = (value: string) => JSON.stringify(value);
  const lines = row.tags.map(({ values }) => `    [${values.map(text).join(", ")}]`);
  const tags = lines.length === 0 ? "[]" : `[\n${lines.join(",\n")}\n  ]`;
  return `{
  "id": ${text(row.messageIdHex)},
  "pubkey": ${text(row.sender)},
  "created_at": ${row.timelineAt},
  "kind": ${row.kind},
  "tags": ${tags},
  "content": ${text(row.plaintext)}
}`;
}

// Quotes

export interface Quote {
  name: string;
  text: string;
  poll: boolean;
}

const firstLine = (text: string) => {
  for (const line of text.split(/[\n\r]/u)) {
    const shown = singleLine(line, 120);
    if (shown) return shown;
  }
  return "";
};

/** A message of the window, `undefined` for one that is not loaded. */
export type LoadedMessage = (messageIdHex: string) => TimelineMessageRecord | undefined;

export const loadedIn =
  (messages: readonly ConversationMessage[] = []): LoadedMessage =>
  (id) =>
    messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline;

/** `null` when the message answers nothing. Only the loaded message, not its preview, tells whether its poll is a valid one. */
export function quoteOf(
  row: TimelineMessageRecord,
  identities: Identities,
  context: BuildContext,
  t: Translate,
  loaded?: LoadedMessage,
): Quote | null {
  if (!row.replyToMessageIdHex) return null;
  const preview = row.replyPreview;
  if (!preview) return { name: t("messages.message"), text: t("messages.message-unavailable"), poll: false };
  const poll = !preview.deleted && preview.sticker === null && preview.kind === kinds.poll;
  const target = poll ? loaded?.(row.replyToMessageIdHex) : undefined;
  const malformed = target?.kind === kinds.poll && target.poll === null;
  return {
    name: nameOf(preview.sender, identities, t),
    text: malformed ? t("messages.poll-unavailable") : firstLine(quoteText(preview, context, t)),
    poll,
  };
}

function quoteText(preview: TimelineReplyPreview, context: BuildContext, t: Translate): string {
  if (preview.deleted) return t(preview.deletionSource === "admin" ? "messages.deleted-by-admin" : "messages.deleted-quote");
  const kind = messageKind(preview);
  if (kind === "unsupported") return t("messages.unsupported");
  if (preview.sticker && preview.plaintext === "") return t("messages.sticker");
  switch (kind) {
    case "poll":
      return pollTitle(preview.plaintext, t);
    case "agentActivity":
    case "agentOperation":
      return agentEvent(preview, t)?.text ?? "";
    case "chat": {
      if (isRemoteGifText(preview.plaintext)) return t("media.gif-from-giphy");
      const { blocks } = buildMarkdown(preview.contentTokens, { ...context, staticTimestamps: true });
      const line = blocks && textFields(blocks, false).map(firstLine).find(Boolean);
      return line || preview.plaintext || mediaLabel(preview.media, t);
    }
    default:
      return "";
  }
}

export function pollTitle(question: string, t: Translate): string {
  const line = singleLine(question, 1024);
  return line ? t("messages.poll-named", { question: line }) : t("messages.poll");
}

export function mediaLabel(media: TimelineMessageRecord["media"], t: Translate): string {
  if (media.length === 0) return "";
  const names = media.flatMap((item) => (item.type === "accepted" ? [singleLine(item.reference.fileName, 255)] : []));
  const [first] = names;
  if (names.length > 1) return `📎 ${t("messages.attachments", { count: names.length })}`;
  return `📎 ${first ?? t("messages.attachment")}`;
}

export function deletedText(row: TimelineMessageRecord, mine: boolean, t: Translate): string {
  if (row.deletionSource === "admin") return t("messages.deleted-by-admin");
  return t(row.deletionSource === "author" && mine ? "messages.deleted-by-you" : "messages.deleted");
}

// The body

/** A message that is one emoji is drawn large and without a bubble. */
export function singleEmoji(text: string): string | null {
  const trimmed = text.trim();
  const { count, cut } = graphemePrefix(trimmed, 1);
  if (count !== 1 || cut) return null;
  return /\p{Emoji}/u.test(trimmed) && /\p{Emoji_Presentation}|\u{fe0f}|\u{20e3}/u.test(trimmed) ? trimmed : null;
}

const maxCollapsedCharacters = 900;
const maxCollapsedLines = 12;

/** How much of a long message is shown at first; `null` when all of it is. */
export function collapsedLength(text: string): number | null {
  const { text: start, cut, count } = graphemePrefix(text, maxCollapsedCharacters);
  let lines = maxCollapsedLines;
  for (const match of start.matchAll(/\r\n|[\n\r\u000B\u000C\u0085]/gu)) {
    lines -= 1;
    if (lines === 0) return graphemePrefix(start.slice(0, match.index), maxCollapsedCharacters).count;
  }
  return cut ? count : null;
}

/** A message so long that it is read on its own. A line break counts as 16 bytes. */
export function needsReader(text: string): boolean {
  const breaks = text.match(/\r\n|[\n\r]/g) ?? [];
  const bytes = new TextEncoder().encode(text).length;
  const size = bytes - breaks.reduce((sum, part) => sum + part.length, 0) + breaks.length * 16;
  return size > 8192 || graphemePrefix(text, maxMessageLength).cut;
}

/** The text as it was written, when its Markdown cannot be shown whole. */
export function readsSource(text: string, hasBlocks: boolean, truncated: boolean): boolean {
  if (truncated) return true;
  return !hasBlocks && (graphemePrefix(text, maxMessageLength).cut || scalarPrefix(text, maxMessageLength * scalarBudget).cut);
}

/** With the names of those mentioned. */
export function sourceText(text: string, mentionName: MentionName): string {
  return textRun(text).replace(
    /@(npub1[02-9ac-hj-np-z]{58})(?![0-9a-z])/g,
    (whole, bech32: string) => {
      const name = mentionName({ hrp: "npub", bech32 });
      return name === null ? whole : `@${name}`;
    },
  );
}

/** What a message without Markdown says. */
export const plainBody = (text: string, mentionName: MentionName) => messageBody(sourceText(text, mentionName));
