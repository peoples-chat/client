// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageSemantics.swift, AgentEventPresentation.swift, and
// in Conversation/: TimelineStore.swift (durableRowStatus) and UnsupportedEventPresentation.swift
// What core/crates/domain/src/conversation/content.rs and actions.rs say of a row: what it is, whose it is, how far it got
// and what it allows. The page read these from the row itself before the core said them (docs/core-split, P4.9).
import type {
  AgentStatus,
  Delivery,
  MessageActions,
  MessageContent,
  TimelineMessageRecord,
  TimelineReplyPreview,
} from "../backend";
import { singleLine } from "../../features/chats/text";
import { sharedContact } from "../../features/conversation/contact/rules";
import { publicKeyOf } from "../../features/conversation/messages/bech32";
import { parseLocation, coordinate } from "../../features/location/location";
import { remoteGif } from "../../features/media/giphy";
import { resolveEmoji, textRuns } from "./customEmoji";

type Row = Pick<
  TimelineMessageRecord,
  "kind" | "deleted" | "plaintext" | "tags" | "thread" | "body" | "messageIdHex" | "sender"
> & { timelineAt?: number };

type Kind = "chat" | "poll" | "agentActivity" | "agentOperation" | "system" | "call" | "unsupported" | "control";

function kindOf({ kind, thread, body }: Row): Kind {
  switch (kind) {
    case 9:
      return "chat";
    case 1111:
      return thread !== null || body.parsed ? "chat" : "unsupported";
    case 1068:
      return "poll";
    case 1201:
      return "agentActivity";
    case 1202:
      return "agentOperation";
    case 1210:
      return "system";
    case 10:
      return "call";
    case 5:
    case 7:
    case 1009:
      return "control";
    default:
      return "unsupported";
  }
}

export function contentOf(row: Row): MessageContent {
  const kind = kindOf(row);
  if (row.deleted) {
    if (kind === "system") return { type: "system" };
    if (kind === "call") return { type: "call" };
    return kind === "agentOperation" || kind === "control" ? { type: "hidden" } : { type: "deleted" };
  }
  switch (kind) {
    case "chat":
      return textContent(row.plaintext);
    case "poll":
      return { type: "poll" };
    case "agentActivity":
    case "agentOperation":
      return agentEvent(kind, row.plaintext) ?? { type: "hidden" };
    case "system":
      return { type: "system" };
    case "call":
      return { type: "call" };
    case "unsupported":
      return unsupported(row);
    case "control":
      return { type: "hidden" };
  }
}

function textContent(text: string): MessageContent {
  const location = parseLocation(text);
  if (location) return { type: "location", latitude: coordinate(location.latitude), longitude: coordinate(location.longitude) };
  const npub = sharedContact(text);
  const accountIdHex = npub === null ? null : publicKeyOf(npub);
  if (npub !== null && accountIdHex !== null) return { type: "contact", accountIdHex, npub };
  const gif = remoteGif(text);
  if (gif) return { type: "remoteGif", url: gif.url, attribution: gif.attribution, playable: /\.gif$/i.test(new URL(gif.url).pathname) };
  return { type: "text" };
}

export function isMine({ direction, sender }: Pick<TimelineMessageRecord, "direction" | "sender">, own: string | null) {
  return direction === "sent" || (own !== null && sender.toLowerCase() === own.toLowerCase());
}

/** A send that a recipient confirmed is sent, also when it was invalidated (question Q4). */
export function deliveryOf(row: TimelineMessageRecord, own: string | null): Delivery {
  const invalidated = row.invalidationStatus !== null;
  if (row.direction !== "sent") return isMine(row, own) && !invalidated ? "sent" : "received";
  if (row.recipientConfirmed) return "sent";
  if (invalidated) return "failed";
  return row.sourceMessageIdHex === null ? "sending" : "sent";
}

/** What the core says of a row to `own`. */
function said(row: TimelineMessageRecord, own: string | null): Partial<TimelineMessageRecord> {
  const preview = row.replyPreview && { ...row.replyPreview, content: previewContent(row.replyPreview) };
  const pictures = resolveEmoji(row.tags, row.media);
  const known = {
    ...row,
    content: contentOf(row),
    textRuns: row.deleted ? null : textRuns(row.plaintext, pictures),
    emojiPictures: [...pictures.values()],
    quotesInThread: row.thread !== null && quotes(row),
    mine: isMine(row, own),
    delivery: deliveryOf(row, own),
  };
  const { content, textRuns: runs, emojiPictures, quotesInThread, mine, delivery } = known;
  const actions = actionsOf(known);
  return { content, textRuns: runs, emojiPictures, quotesInThread, mine, delivery, actions, replyPreview: preview };
}

/** It names what it answers in a `q` tag (timeline.rs). */
function quotes({ tags, replyToMessageIdHex }: TimelineMessageRecord): boolean {
  const quoted = tags.find(({ values }) => values[0] === "q" && values.length >= 2)?.values[1] ?? null;
  return quoted !== null && quoted === replyToMessageIdHex;
}

// What a message allows (actions.rs)

const isMessageId = (id: string) => /^[0-9a-f]{64}$/.test(id);
export const noActions: MessageActions = {
  retry: false,
  reply: false,
  forward: false,
  copy: false,
  edit: false,
  delete: "none",
  vote: false,
};
const isText = ({ type }: MessageContent) => ["text", "location", "contact", "remoteGif"].includes(type);

export function actionsOf(row: TimelineMessageRecord): MessageActions {
  const { content } = row;
  const hasText = row.plaintext.trim() !== "";
  const copy = !row.deleted && (hasText || content.type === "unsupported");
  const retry = row.delivery === "failed";
  if (row.deleted || !isMessageId(row.messageIdHex)) {
    return { ...noActions, retry, copy };
  }
  const valid = row.invalidationStatus === null;
  const chat = isText(content) && row.thread === null;
  const unsent = row.direction === "sent" && row.invalidationStatus === "local_publish_failed" && !row.recipientConfirmed;
  const media = row.media.some((_, index) => !row.emojiPictures.includes(index));
  return {
    retry,
    reply: row.thread === null,
    forward: isText(content) && (hasText || media),
    copy,
    edit: row.mine && chat && valid,
    delete: row.mine ? (unsent ? "discard" : "own") : chat && valid ? "moderated" : "forMe",
    vote: (row.poll?.open ?? false) && (row.delivery === "sent" || row.delivery === "received"),
  };
}

/** The row as the core sends it to `own`. */
export const viewed = (row: TimelineMessageRecord, own: string | null): TimelineMessageRecord => ({ ...row, ...said(row, own) });

/**
 * Says it in the row itself, which the fake keeps for one account. A window hands out the rows the fake keeps, and tests
 * change them there as MDK would.
 */
export function sayIn(row: TimelineMessageRecord, own: string | null): TimelineMessageRecord {
  return Object.assign(row, said(row, own));
}

const previewContent = (preview: TimelineReplyPreview) => contentOf({ ...preview, tags: [] });

// Agents

const maxJsonBytes = 64 * 1024;

function agentEvent(kind: "agentActivity" | "agentOperation", plaintext: string): MessageContent | null {
  if (new TextEncoder().encode(plaintext).length > maxJsonBytes) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const fields = payload as Record<string, unknown>;
  const field = (name: string) => (typeof fields[name] === "string" ? fields[name] : null);
  const normal = (name: string) => field(name)?.trim().toLowerCase() || null;
  const text = singleLine(field("text"), 140) ?? singleLine(field("preview"), 140);
  if (text === null) return null;
  if (kind === "agentActivity") return { type: "agentActivity", text, status: activity(normal("status")) };
  const name = normal("name");
  const eventType = normal("event_type");
  const operations = ["tool_call", "approval", "hook", "handoff", "delivery"];
  return {
    type: "agentOperation",
    text,
    label: name ? singleLine(name.replaceAll("_", " "), 80) : eventType && singleLine(capitalized(eventType), 80),
    operation: eventType && operations.includes(eventType) ? (camel(eventType) as never) : "other",
  };
}

const camel = (raw: string) => raw.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
const capitalized = (raw: string) => raw.replaceAll("_", " ").replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());

function activity(status: string | null): AgentStatus {
  switch (status) {
    case "thinking":
      return { state: "thinking" };
    case "running":
    case "started":
    case "in_progress":
      return { state: "working", label: singleLine(capitalized(status), 80) };
    case "done":
    case "completed":
    case "finished":
      return { state: "done" };
    default:
      return { state: "other", label: status && singleLine(capitalized(status), 80) };
  }
}

// Events of other apps

function unsupported(row: Row): MessageContent {
  const first = (name: string) => row.tags.find(({ values }) => values[0] === name && values.length > 1)?.values[1] ?? null;
  return {
    type: "unsupported",
    kind: row.kind,
    title: singleLine(first("subject") ?? first("title"), 120),
    summary: singleLine(first("alt"), 280),
    json: eventJson(row),
  };
}

function eventJson(row: Row): string {
  const text = (value: string) => JSON.stringify(value);
  const lines = row.tags.map(({ values }) => `    [${values.map(text).join(", ")}]`);
  const tags = lines.length === 0 ? "[]" : `[\n${lines.join(",\n")}\n  ]`;
  return `{
  "id": ${text(row.messageIdHex)},
  "pubkey": ${text(row.sender)},
  "created_at": ${row.timelineAt ?? 0},
  "kind": ${row.kind},
  "tags": ${tags},
  "content": ${text(row.plaintext)}
}`;
}

/** A row as a test writes it: what the core says of it may be left out. */
export type UnviewedRow = Omit<
  TimelineMessageRecord,
  "content" | "textRuns" | "emojiPictures" | "quotesInThread" | "mine" | "delivery" | "actions"
> &
  Partial<TimelineMessageRecord>;

/** For a test's row: what the core would say of it, unless the test says it itself. */
export function asViewed(row: UnviewedRow, own: string | null): TimelineMessageRecord {
  const { content, mine, delivery, actions } = row;
  const unsaid: Pick<
    TimelineMessageRecord,
    "content" | "textRuns" | "emojiPictures" | "quotesInThread" | "mine" | "delivery" | "actions"
  > = {
    content: { type: "text" },
    textRuns: null,
    emojiPictures: [],
    quotesInThread: false,
    mine: false,
    delivery: "received",
    actions: noActions,
  };
  const said = viewed({ ...unsaid, ...row }, own);
  const given = { ...said, ...(content && { content }), ...(mine !== undefined && { mine }), ...(delivery && { delivery }) };
  return { ...given, actions: actions ?? actionsOf(given) };
}

/** A quote's preview for a test, with what the core would say it is. */
export const asPreview = (preview: Omit<TimelineReplyPreview, "content">): TimelineReplyPreview => ({
  ...preview,
  content: previewContent({ ...preview, content: { type: "text" } }),
});
