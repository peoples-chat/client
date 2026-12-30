// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AgentEventPresentation.swift and MessagePreview.swift, and in
// Conversation/: TimelineStore.swift (visibleTimelineItem, replyPreview), TimelineItem.swift (showsFooter),
// ChatSurfacePresentation.swift (SingleEmojiMessagePresentation) and MessageBubble.swift (MessageBodyCollapsePresentation,
// TranscriptMessagePreview)
// What a message's bubble says, without a screen. What the message is, whose it is and how far it got is the core's
// (`content`, `mine`, `delivery`: core/crates/domain/src/conversation/content.rs).
import type {
  AgentOperation,
  ConversationIdentity,
  ConversationMessage,
  MessageContent,
  TimelineMessageRecord,
  TimelineReplyPreview,
} from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import type { IconName } from "../../../ui";
import { groupSystemText } from "../../chats/groupSystem";
import { personName, singleLine } from "../../chats/text";
import type { ClusterPosition } from "../timeline/clusters";
import { publicKeyOf } from "./bech32";
import { buildMarkdown, type BuildContext, type MentionName, textFields } from "./markdown";
import { graphemePrefix, maxMessageLength, messageBody, scalarBudget, scalarPrefix, textRun } from "./sanitize";

type Identities = ReadonlyMap<string, ConversationIdentity>;

/** A chat message: words, a place, a person or a GIF, with or without attachments or a sticker. */
export const isText = ({ type }: MessageContent) =>
  type === "text" || type === "location" || type === "contact" || type === "remoteGif";

/**
 * The user's newest message in what is shown, which says in a word how it went (UI spec U10, decision 56): a text or a poll
 * of theirs, from this device or another, that is not deleted. `null` while newer messages are still to load.
 */
export function newestOwnMessage(
  messages: readonly Pick<ConversationMessage, "timeline">[],
  hasMoreAfter: boolean,
): string | null {
  if (hasMoreAfter) return null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index]?.timeline;
    if (!row) continue;
    if ((isText(row.content) || row.content.type === "poll") && !row.deleted && row.mine) return row.messageIdHex;
  }
  return null;
}

/** The time is below the last message of a run, and below one there is something to say of. */
export function showsFooter(row: TimelineMessageRecord, { endsCluster }: ClusterPosition): boolean {
  const { delivery } = row;
  return endsCluster || row.deleted || row.edit !== null || row.hasReports || delivery === "sending" || delivery === "failed";
}

/** The window's people come named by what the account calls them first. */
export function nameOf(accountIdHex: string, identities: Identities, t: Translate): string {
  const name = personName(identities.get(accountIdHex)?.displayName);
  // A key is not a name, whoever says so.
  return name === null || /^[0-9a-f]{64}$/i.test(name) ? t("chats.unknown-user") : name;
}

export function mentionNames(identities: Identities): MentionName {
  return ({ bech32 }) => {
    const id = publicKeyOf(bech32);
    const identity = id === null ? undefined : identities.get(id);
    // Not a made-up name: one the account gave, or the person's own.
    return identity && (identity.nickname !== null || identity.hasCachedProfile) ? personName(identity.displayName) : null;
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
  const known = (id: string | null, name: string | null) => {
    const identity = id === null ? undefined : identities.get(id.toLowerCase());
    return personName(identity?.nickname) ?? personName(name) ?? identity?.displayName ?? null;
  };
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

export interface AgentEvent {
  text: string;
  status: string | null;
  icon: IconName;
  /** The icon says the status. */
  statusInIcon: boolean;
}

const operationIcons: Record<AgentOperation, IconName> = {
  toolCall: "sliders",
  approval: "shield",
  hook: "link",
  handoff: "forward",
  delivery: "arrow-up-right",
  other: "sliders",
};

/** What an agent's event says, in words and an icon. `null` for a message that is no agent's. */
export function agentEvent(content: MessageContent, t: Translate): AgentEvent | null {
  if (content.type === "agentOperation") {
    return { text: content.text, status: content.label ?? null, icon: operationIcons[content.operation], statusInIcon: false };
  }
  if (content.type !== "agentActivity") return null;
  const { text, status } = content;
  switch (status.state) {
    case "thinking":
      return { text, status: t("messages.agent-thinking"), icon: "more", statusInIcon: true };
    case "working":
      return { text, status: status.label ?? null, icon: "clock", statusInIcon: true };
    case "done":
      return { text, status: t("messages.agent-done"), icon: "tick", statusInIcon: true };
    case "other":
      return { text, status: status.label ?? null, icon: "chevron-right", statusInIcon: false };
  }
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
  const poll = !preview.deleted && preview.sticker === null && preview.content.type === "poll";
  const target = poll ? loaded?.(row.replyToMessageIdHex) : undefined;
  const malformed = target?.content.type === "poll" && target.poll === null;
  return {
    name: nameOf(preview.sender, identities, t),
    text: malformed ? t("messages.poll-unavailable") : firstLine(quoteText(preview, context, t)),
    poll,
  };
}

function quoteText(preview: TimelineReplyPreview, context: BuildContext, t: Translate): string {
  if (preview.deleted) return t(preview.deletionSource === "admin" ? "messages.deleted-by-admin" : "messages.deleted-quote");
  const { content } = preview;
  if (content.type === "unsupported") return t("messages.unsupported");
  if (preview.sticker && preview.plaintext === "") return t("messages.sticker");
  switch (content.type) {
    case "poll":
      return pollTitle(preview.plaintext, t);
    case "agentActivity":
    case "agentOperation":
      return content.text;
    case "text":
    case "location":
    case "contact":
    case "remoteGif": {
      if (content.type === "remoteGif") return t("media.gif-from-giphy");
      const { blocks } = buildMarkdown(preview.body, { ...context, staticTimestamps: true });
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
