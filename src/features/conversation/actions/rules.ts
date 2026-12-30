// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageMutationPresentation.swift (MessageEditingPolicy,
// MessageDeletePolicy, MessageDeletePresentation), MessageActionsMenu.swift (the order of the actions, Forward after Reply),
// MessageEditHistory.swift,
// MessageDetailsSheets.swift (MessageInfoPresentation), ChatSurfacePresentation.swift (MessageSelectionPolicy.combinedCopyText),
// ConversationViewModel.swift (deleteCapability) and ConversationView.swift (canReply, the selection bar), and
// whitenoise-ios/whitenoise-ios/Core/MessagePreview.swift (copyBody)
// What can be done with a message, without a screen: what the message allows, as the core says it, where the user may act.
import type { TimelineEditVersion, TimelineMessageRecord } from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import { singleLine } from "../../chats/text";
import { isLocalRow } from "../composer/optimistic";
import { admitsText } from "../composer/sizeLimit";
import { type MentionName } from "../messages/markdown";
import { isText, mediaLabel, pollTitle } from "../messages/rules";

/**
 * Who looks, and what they may do in the chat (the window's header). A message says what it allows itself (its `actions`);
 * the two together are what is offered.
 */
export interface Viewer {
  ownAccountIdHex: string;
  canSend: boolean;
  /** An admin of a group deletes others' messages for everyone. */
  canModerate: boolean;
}

/** Whether a row is a bubble, which has actions and can be selected. The others are lines, or show nothing. */
export function isBubble({ content }: TimelineMessageRecord): boolean {
  return isText(content) || ["poll", "unsupported", "agentActivity", "deleted"].includes(content.type);
}

/** A deleted message has none, and neither has one MDK does not know yet. */
export const hasActions = (row: TimelineMessageRecord) => isBubble(row) && !row.deleted && !isLocalRow(row.messageIdHex);

export const canReply = (row: TimelineMessageRecord, { canSend }: Viewer) => canSend && row.actions.reply;

export const canEdit = (row: TimelineMessageRecord, { canSend }: Viewer) => canSend && row.actions.edit;

/** The text an edit saves; null when it is blank or too long. It is never shortened. */
export function editedText(text: string): string | null {
  const trimmed = text.trim();
  return trimmed !== "" && admitsText(trimmed) ? trimmed : null;
}

/**
 * The token of a message that may not be published yet. MDK then publishes the edit after it.
 */
export const pendingEditToken = (row: TimelineMessageRecord) =>
  row.clientToken && row.delivery === "sending" ? row.clientToken : null;

export interface DeleteCapability {
  forMe: boolean;
  forEveryone: boolean;
}

const unavailable: DeleteCapability = { forMe: false, forEveryone: false };

/** `isHidden`: deleted for the user a moment ago, before the core says so. */
export function deleteCapability(row: TimelineMessageRecord, viewer: Viewer, isHidden = false): DeleteCapability {
  const deletion = row.actions.delete;
  if (isHidden || deletion === "none") return unavailable;
  const allowed = deletion === "own" || (deletion === "moderated" && viewer.canModerate);
  return { forMe: true, forEveryone: viewer.canSend && allowed };
}

/**
 * The rows of the delete sheet (5.2.20): both ways, or one Delete that removes it from this device only. White Noise words the
 * same three cases as paragraphs (MessageDeletePresentation); the design has none.
 */
export const deleteRows = ({ forEveryone }: DeleteCapability): "both" | "thisDevice" => (forEveryone ? "both" : "thisDevice");

// Copying

export const canCopy = (row: TimelineMessageRecord) => row.actions.copy;

/** The text as it was written, with the names of those mentioned. */
export function copyText(row: TimelineMessageRecord, mentionName: MentionName, t: Translate): string {
  const { content } = row;
  switch (content.type) {
    case "unsupported":
      return content.json;
    case "poll":
      return `📊 ${pollTitle(row.plaintext, t)}`;
    case "agentActivity":
    case "agentOperation":
      return content.text;
    case "text":
    case "location":
    case "contact":
    case "remoteGif":
      if (row.plaintext === "") return row.sticker ? t("messages.sticker") : mediaLabel(row.media, t);
      return row.plaintext.replace(/@(npub1[02-9ac-hj-np-z]{58})(?![0-9a-z])/g, (whole, bech32: string) => {
        const name = mentionName({ hrp: "npub", bech32 });
        return name === null ? whole : `@${name}`;
      });
    default:
      return "";
  }
}

/** Those of several messages, in their order, with a blank line between. */
export const combinedText = (texts: readonly string[]) => texts.filter((text) => text.trim() !== "").join("\n\n");

// The menu

export type ActionId = "retry" | "reply" | "forward" | "copy" | "edit" | "select" | "info" | "delete";

/**
 * In the order of the menu: the design's (m-message-actions, 5.2.18), as Brian decided on 2026-12-02 (#988). The edit history
 * opens from the "Edited" label, not from here. Forward follows Reply, as the design draws it (#915). Other features' actions come after `reply` (threads, votes) and before
 * `delete` (report, block).
 */
export function availableActions(row: TimelineMessageRecord, viewer: Viewer): ActionId[] {
  const { forMe, forEveryone } = deleteCapability(row, viewer);
  const all: [ActionId, boolean][] = [
    ["retry", row.actions.retry],
    ["reply", canReply(row, viewer)],
    ["forward", row.actions.forward],
    ["copy", canCopy(row)],
    ["edit", canEdit(row, viewer)],
    ["select", true],
    ["info", true],
    ["delete", forMe || forEveryone],
  ];
  return all.flatMap(([id, offered]) => (offered ? [id] : []));
}

/** It never left this device, so it is discarded, not deleted: nobody has it. The only rows MDK discards. */
export const isUnsent = (row: TimelineMessageRecord) => row.actions.delete === "discard";

// The edit history

const maxVersionLength = 1000;

export interface VersionRow {
  id: string;
  /** 1 is the first edit. The text before it is not among them. */
  number: number;
  text: string;
  editedAt: number;
  isCurrent: boolean;
}

/** The rows so far with those of the next page after them, newest first. A page has its versions oldest first. */
export function withVersions(rows: readonly VersionRow[], versions: readonly TimelineEditVersion[], editCount: number): VersionRow[] {
  const known = new Set(rows.map(({ id }) => id));
  const added = [...versions].reverse().flatMap((version, index): VersionRow[] =>
    known.has(version.messageIdHex)
      ? []
      : [
          {
            id: version.messageIdHex,
            number: Math.max(1, editCount - rows.length - index),
            text: singleLine(version.plaintext, maxVersionLength) ?? "",
            editedAt: version.editedAt,
            isCurrent: rows.length === 0 && index === 0,
          },
        ],
  );
  return [...rows, ...added];
}

// Moments. Seconds; 0 is not known.

const format = (seconds: number, locale: string, options: Intl.DateTimeFormatOptions) =>
  seconds > 0 ? new Intl.DateTimeFormat(locale, options).format(seconds * 1000) : null;

export const versionTime = (seconds: number, locale: string) =>
  format(seconds, locale, { dateStyle: "medium", timeStyle: "short" });

export const exactTime = (seconds: number, locale: string) => format(seconds, locale, { dateStyle: "long", timeStyle: "medium" });

const day = 24 * 60 * 60;

/**
 * When it disappears, as "in 5 minutes" or "in 6 days": the design's "Disappears in…" (5.2.19). White Noise gives the date beyond a
 * day. Null when the message does not disappear.
 */
export function expiryText(
  { retentionSeconds, retentionExpiresAt }: Pick<TimelineMessageRecord, "retentionSeconds" | "retentionExpiresAt">,
  nowMs: number,
  locale: string,
  t: Translate,
): string | null {
  if (!retentionSeconds || !retentionExpiresAt) return null;
  const left = retentionExpiresAt - Math.floor(nowMs / 1000);
  if (left <= 0) return t("messageActions.expired");
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  if (left < 60) return relative.format(left, "second");
  if (left < 60 * 60) return relative.format(Math.floor(left / 60), "minute");
  if (left < day) return relative.format(Math.floor(left / 3600), "hour");
  return relative.format(Math.floor(left / day), "day");
}

export const shortKey = (npub: string) => (npub.length > 20 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub);
