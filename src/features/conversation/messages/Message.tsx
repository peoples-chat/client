// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: MessageBubble.swift, ChatSurfacePresentation.swift
// (MessageMetadataFooter, MessageFailureNotice), GroupSystemEventRow.swift, AgentEventRow.swift and TimelineStore.swift
// (replyPreview: no quote of somebody blocked), with MessageBubble.swift's GroupMessageIdentityLane and GroupMessageAvatar
// and TimelineItem.swift (showsAvatar: the picture at the end of a run). Drawn as m-chat and m-group-chat. The reaction
// chips follow whitenoise-android ui/conversation/reactions/ReactionPills.kt (no count on a single reaction).
// A row of the timeline: a bubble, or a line about the group.
import { type ReactNode, useMemo, useState } from "react";
import type { Delivery, MessageContent, MessageRadio, TimelineMessageRecord } from "../../../backend/backend";
import { callLineView } from "../../calls/line";
import { waitingKey } from "../../radio/rules";
import { useT } from "../../../i18n";
import { classes, Icon, Sheet } from "../../../ui";
import type { PhotoCard } from "../../media/polaroid/Polaroids";
import { PersonAvatar } from "../../people/PersonAvatar";
import type { TimelineRow } from "../timeline/Timeline";
import type { MessageActions } from "./actions";
import { Writing } from "./Writing";
import { npubOf } from "./bech32";
import { bodyText, type BuiltMarkdown, type BuildContext, excerpt } from "./markdown";
import { MarkdownView } from "./MarkdownView";
import { CopyLinks, MessageActionsContext } from "./MessageLink";
import "./messages.css";
import {
  type AgentEvent,
  agentEvent,
  collapsedLength,
  deletedText,
  isText,
  type LoadedMessage,
  mediaLabel,
  nameOf,
  needsReader,
  plainBody,
  pollTitle,
  quoteOf,
  readsSource,
  showsFooter,
  singleEmoji,
  sourceText,
  systemIcon,
  systemText,
} from "./rules";
import { elided, graphemePrefix, reactionEmoji } from "./sanitize";
import { type SenderTone, toneOf } from "./senderTones";
import { UnsupportedEventCard } from "./UnsupportedEvent";
import { useDisplayLocale, useMarkdown } from "./useMarkdown";

/** What other features draw inside a bubble. Without them a message says what it has. */
export interface MessageParts {
  /** The photos of a message that has nothing but photos, which lie on the page without a bubble. Null: it is a bubble. */
  photos?(row: TimelineMessageRecord, card: PhotoCard): ReactNode;
  attachments?(row: TimelineMessageRecord): ReactNode;
  sticker?(row: TimelineMessageRecord): ReactNode;
  poll?(row: TimelineMessageRecord): ReactNode;
  /** In place of the text. Nothing: the text. */
  text?(row: TimelineMessageRecord): ReactNode;
  /** Above the text: the link preview and Nostr event cards. */
  preview?(row: TimelineMessageRecord): ReactNode;
}

export interface MessageProps extends TimelineRow {
  ownAccountIdHex: string | null;
  /** In a chat of two nobody's name is on a bubble. */
  group: boolean;
  actions: MessageActions;
  parts?: MessageParts;
  /** The messages of the window. Without it, the quote of a poll that cannot be displayed says its question. */
  loaded?: LoadedMessage;
  /** No relay can be reached: a message of the user's that waits for one says so (m-chat-radio, #1032). */
  offline?: boolean;
  /** The user's newest message in the chat (`newestOwnMessage`): once it went out, "Sent" is under it (U10). */
  newest?: boolean;
  /** In a group, the colours of its members' names, given out among them (`groupTones`, U26). */
  senderTones?: ReadonlyMap<string, SenderTone>;
  /** Messages are being chosen: no lane of pictures beside them (ConversationView.swift, isSelectingMessages). */
  choosing?: boolean;
}

export function Message(props: MessageProps) {
  const { timeline } = props.message;
  const { content } = timeline;
  if (content.type === "hidden") return null;
  if (content.type === "system") return <SystemRow {...props} />;
  if (content.type === "call") return <CallLineRow {...props} />;
  return (
    <MessageActionsContext value={props.actions}>
      {content.type === "agentOperation" ? <AgentOperation {...props} /> : <Bubble {...props} kind={bubbleKind(content)} />}
    </MessageActionsContext>
  );
}

/** A deleted message is a chat message's bubble that says so. */
function bubbleKind(content: MessageContent): BubbleKind {
  if (content.type === "poll" || content.type === "agentActivity" || content.type === "unsupported") return content.type;
  return isText(content) || content.type === "deleted" ? "chat" : "unsupported";
}

function SystemRow({ message, identities, ownAccountIdHex }: MessageProps) {
  const t = useT();
  const locale = useDisplayLocale();
  const text = systemText(message, identities, { ownAccountIdHex, locale, t });
  if (text === null) return null;
  return (
    <div className="message-system" data-testid="system-row">
      <Icon name={systemIcon(message.timeline.groupSystem?.systemType ?? "")} size={14} />
      <span>{text}</span>
    </div>
  );
}

/** A call that is over, as a line between the messages (#997). Other call signals never reach the window. */
function CallLineRow({ message, ownAccountIdHex }: MessageProps) {
  const t = useT();
  if (!message.call) return null;
  const { text, missed } = callLineView(message.call, ownAccountIdHex, t);
  return (
    <div className="message-system" data-testid="call-line" data-missed={missed || undefined}>
      <Icon name={message.call.video ? "video" : "phone"} size={14} />
      <span>{text}</span>
    </div>
  );
}

function AgentOperation({ message: { timeline }, identities }: MessageProps) {
  const t = useT();
  const event = agentEvent(timeline.content, t);
  if (!event) return null;
  return (
    <div className="message-operation" data-testid="agent-operation">
      <span className="message-operation-by">
        {nameOf(timeline.sender, identities, t)} <Icon name={event.icon} size={14} />
      </span>
      <span>{event.text}</span>
      {event.status && <span className="message-operation-by">{event.status}</span>}
    </div>
  );
}

type BubbleKind = "chat" | "poll" | "agentActivity" | "unsupported";

function Bubble({
  kind,
  message,
  cluster,
  identities,
  showMessage,
  group,
  actions,
  parts,
  loaded,
  offline = false,
  newest = false,
  senderTones,
  choosing = false,
}: MessageProps & { kind: BubbleKind }) {
  const t = useT();
  const { timeline: row } = message;
  const markdown = useMarkdown(row.body, identities);
  const { mine, delivery: state } = row;
  const agent = useMemo(() => agentEvent(row.content, t), [row.content, t]);
  const [spills, setSpills] = useState(false);
  // It travelled by radio (#1032); one of the user's that went neither way waits for a relay.
  const radio = message.radio ?? null;
  const waits = mine && state === "sending" && offline && radio === null && !row.deleted;
  if (waits && row.media.length > 0) return <WaitingMedia row={row} />;

  const name = nameOf(row.sender, identities, t);
  // A reply to somebody blocked comes without their words (conversation/withheld.rs).
  const quote = row.deleted ? null : quoteOf(row, identities, markdown.context, t, loaded);
  const reactions = row.deleted ? null : message.references.reactions;
  const failed = state === "failed" && !row.deleted;
  const onFailed = failed ? actions.showFailed : undefined;
  // What came by radio says so below every bubble (m-chat-radio).
  const footer = showsFooter(row, cluster) || radio !== null;
  // The notice takes the place of the time, but not of what else is said there.
  const saysTime = footer && (!onFailed || row.edit !== null || row.hasReports);
  const emoji = standaloneEmoji(kind, row, quote !== null, markdown);
  // In a word at the user's newest message once it went out (U10), for a screen reader: everyone else sees the tick. One that waits keeps its clock, a failed one its
  // notice, and one that went by radio its radio line (m-chat-radio).
  const saysSent = newest && mine && state === "sent" && radio === null && !row.deleted;
  const footerSaying = (visible: boolean) => (
    <Footer
      row={row}
      state={state}
      mine={mine}
      mark={!row.deleted && !onFailed}
      actions={actions}
      visible={visible}
      radio={radio}
      waits={waits}
    />
  );
  const footerView = footerSaying(saysTime);
  // In a group somebody else's messages have a lane beside them, with their picture at the end of their run and their
  // name, in their colour, at its start (MessageBubble.swift: GroupMessageIdentityLane, showsSenderName).
  // A poll is everybody's: a card as wide as the chat, without a lane.
  const poll = kind === "poll" && row.poll !== null && row.poll !== undefined && !row.deleted;
  const laned = !mine && group && !choosing && !poll;
  const sender = !mine && group && cluster.startsCluster && (
    <Sender row={row} name={name} tone={toneOf(senderTones, row.sender)} actions={actions} />
  );
  // Words that fit stand on the photo's own card. A quote, a link and what is longer are in a bubble below it.
  const written = quote === null && !spills ? cardText(row) : null;
  const below = quote !== null || (row.plaintext !== "" && written === null);
  const photos =
    kind === "chat" && !row.deleted && row.media.length > 0
      ? parts?.photos?.(row, {
          id: row.clientToken ?? row.messageIdHex,
          sender: sender || null,
          caption: written,
          // A photo has its time on it, also in the middle of a run.
          footer: below ? null : footerSaying(true),
          onSpill: () => setSpills(true),
        })
      : null;
  const surface =
    photos && !below ? (
      photos
    ) : emoji !== null ? (
      <div className="message-emoji" data-testid="standalone-emoji">
        {sender}
        <span>{emoji}</span>
        {footerView}
      </div>
    ) : (
      <div
        className={classes(
          "message-bubble",
          mine && radio !== null && "message-bubble-radio",
          waits && "message-bubble-waiting",
        )}
        data-testid="bubble"
      >
        {!photos && sender}
        {quote && (
          <button
            type="button"
            className="message-quote"
            aria-label={`${t("messages.reply-to", { name: quote.name })}: ${quote.text}`}
            data-testid="quote"
            onClick={() => showMessage(row.replyToMessageIdHex ?? "")}
          >
            <span className="message-quote-name">{quote.name}</span>
            <span className="message-quote-text">{quote.text}</span>
          </button>
        )}
        <Content kind={kind} row={row} mine={mine} name={name} agent={agent} markdown={markdown} parts={parts} without={photos ? "media" : undefined} />
        {footerView}
      </div>
    );
  return (
    <div
      className={classes("message", mine && "message-own", laned && "message-laned", poll && "message-poll")}
      role="group"
      aria-label={mine ? t("messages.message-from-you") : t("messages.message-from", { name })}
      data-testid="message"
      data-state={state}
    >
      {laned ? (
        <div className="message-line">
          <div className="message-lane" data-testid="sender-lane">
            {cluster.endsCluster && <SenderAvatar row={row} name={name} actions={actions} />}
          </div>
          {photos && below ? (
            <div className="message-with-photos">
              {photos}
              {surface}
            </div>
          ) : (
            surface
          )}
        </div>
      ) : (
        <>
          {below && photos}
          {surface}
        </>
      )}
      {reactions && (reactions.items.length > 0 || reactions.omittedKinds > 0) && (
        <Reactions
          reactions={reactions}
          onShow={actions.showReactions && (() => actions.showReactions?.(row.messageIdHex))}
          onToggle={actions.toggleReaction && ((emoji) => actions.toggleReaction?.(row.messageIdHex, emoji))}
        />
      )}
      {saysSent && (
        <p className="ui-visually-hidden" data-testid="message-sent">
          {t("messages.sent")}
        </p>
      )}
      {onFailed && (
        <button type="button" className="message-failed" data-testid="failed-notice" onClick={() => onFailed(row.messageIdHex)}>
          <Icon name="info" size={15} />
          {t("messages.failed-options")}
        </button>
      )}
      {mine && state === "sending" && radio?.confirmation === "timedOut" && (
        <p className="message-radio-note" data-testid="radio-timed-out">
          {t("radio.timed-out")}
        </p>
      )}
    </div>
  );
}

/** A caption that can be written on a photo's card: a line without links, mentions or anything else that has its own look. */
export function cardText({ plaintext, sticker }: TimelineMessageRecord): string | null {
  const text = plaintext.trim();
  return text !== "" && text.length <= 80 && !sticker && !/[\n*_`~#>|[\]@\\]|:\/\/|www\.|nostr:/i.test(text) ? text : null;
}

/** A photo, a video, a voice message or a file of the user's that waits for a relay: media never goes by radio. */
function WaitingMedia({ row }: { row: TimelineMessageRecord }) {
  const t = useT();
  const said = t(waitingKey(row.media));
  return (
    <div className="message message-own" role="group" aria-label={t("messages.message-from-you")} data-testid="message" data-state="sending">
      <div className="message-waiting" data-testid="message-waiting">
        <Icon name="clock" size={16} />
        <span>{said}</span>
      </div>
    </div>
  );
}

function Sender({
  row,
  name,
  tone,
  actions,
}: {
  row: TimelineMessageRecord;
  name: string;
  tone: SenderTone;
  actions: MessageActions;
}) {
  return (
    <button
      type="button"
      className={`message-sender message-sender-${tone}`}
      data-tone={tone}
      data-testid="sender"
      onClick={() => actions.openProfile(npubOf(row.sender.toLowerCase()))}
    >
      {name}
    </button>
  );
}

/** At the end of a person's run, level with the bottom of the bubble: their picture, or their initials. */
function SenderAvatar({ row, name, actions }: { row: TimelineMessageRecord; name: string; actions: MessageActions }) {
  const t = useT();
  return (
    <button
      type="button"
      className="message-avatar"
      aria-label={name}
      title={t("safety.view-profile")}
      data-testid="sender-avatar"
      onClick={() => actions.openProfile(npubOf(row.sender.toLowerCase()))}
    >
      <PersonAvatar accountIdHex={row.sender} name={name} size={laneWidth} />
    </button>
  );
}

/** White Noise's lane, a little wider: 34, 7 from the bubble (MessageBubble.swift, GroupMessageIdentityLane). */
const laneWidth = 34;

function standaloneEmoji(kind: BubbleKind, row: TimelineMessageRecord, quotes: boolean, markdown: BuiltMarkdown): string | null {
  const stands = kind === "chat" && !row.deleted && !quotes && !row.sticker && row.media.length === 0 && !markdown.truncated;
  if (!stands || !/[^\x00-\x7f&]|&/.test(row.plaintext)) return null;
  return singleEmoji(markdown.blocks ? bodyText(markdown.blocks) : row.plaintext);
}

function Content({
  kind,
  row,
  mine,
  name,
  agent,
  markdown,
  parts = {},
  without,
}: {
  kind: BubbleKind;
  row: TimelineMessageRecord;
  mine: boolean;
  name: string;
  agent: AgentEvent | null;
  markdown: BuiltMarkdown & { context: BuildContext };
  parts?: MessageParts;
  /** What is shown elsewhere. */
  without?: "media";
}) {
  const t = useT();
  if (row.deleted) {
    return (
      <span className="message-note" data-testid="deleted">
        <Icon name="trash" size={16} />
        {deletedText(row, mine, t)}
      </span>
    );
  }
  if (agent) {
    return (
      <div className="message-agent" data-testid="agent-activity">
        <span className="message-note">
          {agent.text}
          {agent.icon === "more" ? (
            <Writing label={agent.status ?? undefined} />
          ) : (
            <Icon name={agent.icon} size={15} label={agent.statusInIcon ? (agent.status ?? undefined) : undefined} />
          )}
        </span>
        {!agent.statusInIcon && agent.status && agent.status !== agent.text && <small>{agent.status}</small>}
      </div>
    );
  }
  if (kind === "unsupported") return <UnsupportedEventCard row={row} senderName={name} />;
  if (kind === "poll") {
    if (!row.poll) return <span className="message-note">{t("messages.poll-unavailable")}</span>;
    return parts.poll?.(row) ?? <span>{pollTitle(row.poll.question, t)}</span>;
  }
  return (
    <>
      {row.sticker && (parts.sticker?.(row) ?? <span className="message-note">{t("messages.sticker")}</span>)}
      {row.media.length > 0 && without !== "media" && (parts.attachments?.(row) ?? <Attachments row={row} />)}
      {row.plaintext !== "" && (
        <>
          {parts.preview?.(row)}
          {parts.text?.(row) ?? <Body row={row} markdown={markdown} />}
        </>
      )}
    </>
  );
}

function Attachments({ row }: { row: TimelineMessageRecord }) {
  const t = useT();
  return row.media.map((item) => (
    <span key={item.attachmentIndex} className="message-note" data-testid="attachment">
      <Icon name="file" size={16} />
      {item.type === "accepted"
        ? mediaLabel([item], t).slice(3)
        : t(item.rejection.kind === "unsupportedFormat" ? "messages.attachment-unsupported" : "messages.attachment-unreadable")}
    </span>
  ));
}

function Body({ row, markdown }: { row: TimelineMessageRecord; markdown: BuiltMarkdown & { context: BuildContext } }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [reading, setReading] = useState(false);
  const { blocks, truncated, context } = markdown;
  const plain = useMemo(
    () => (blocks ? null : plainBody(row.plaintext, context.mentionName)),
    [blocks, row.plaintext, context],
  );
  const length = useMemo(() => collapsedLength(blocks ? bodyText(blocks) : (plain ?? "")), [blocks, plain]);
  const reader = useMemo(() => truncated || needsReader(row.plaintext), [truncated, row.plaintext]);
  const shown = expanded ? null : length;
  return (
    <>
      <div className="message-body" data-testid="message-body">
        {blocks ? (
          <MarkdownView blocks={shown === null ? blocks : excerpt(blocks, shown)} />
        ) : (
          <p className="md-text">{shown === null ? plain : `${graphemePrefix(plain ?? "", shown).text.trim()}…`}</p>
        )}
      </div>
      {blocks && <CopyLinks blocks={blocks} />}
      {(shown !== null || reader) && (
        <button
          type="button"
          className="message-more"
          aria-expanded={reader ? undefined : expanded}
          data-testid="read-more"
          onClick={() => (reader ? setReading(true) : setExpanded(true))}
        >
          {t("messages.read-more")}
          {!reader && <Icon name="chevron-down" size={14} />}
        </button>
      )}
      {reading && (
        <Sheet title={t("messages.message")} onClose={() => setReading(false)} data-testid="reader">
          <div className="message-sheet-body message-body">
            {blocks && !readsSource(row.plaintext, true, truncated) ? (
              <MarkdownView blocks={blocks} />
            ) : (
              <p className="md-text">
                {readsSource(row.plaintext, blocks !== null, truncated)
                  ? sourceText(row.plaintext, context.mentionName)
                  : plain}
              </p>
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}

const marks = { sending: "clock", sent: "tick", failed: "info" } as const;

/** Where it is not shown a screen reader still says it. */
function Footer({
  row,
  state,
  mine,
  mark,
  visible,
  actions,
  radio,
  waits,
}: {
  row: TimelineMessageRecord;
  state: Delivery;
  mine: boolean;
  mark: boolean;
  visible: boolean;
  actions: MessageActions;
  radio: MessageRadio | null;
  waits: boolean;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(row.timelineAt * 1000);
  const { showEdits } = actions;
  // Until its relay copy goes, a message sent by radio has the radio's tick: "confirmed by the other radio" and no more.
  const byRadio = state === "sending" && radio?.outgoing ? radio.confirmation : null;
  const markIcon = byRadio === "confirmed" ? "tick" : state === "received" ? null : marks[state];
  const markLabel =
    byRadio === "confirmed"
      ? t("radio.confirmed")
      : byRadio === "awaiting"
        ? t("radio.awaiting")
        : waits
          ? t("radio.waits-text")
          : t(`messages.${state === "received" ? "sent" : state}`);
  return (
    <div className={classes(visible ? "message-meta" : "ui-visually-hidden", radio && "message-meta-radio")} data-testid="message-meta">
      {radio && (
        <span className="message-radio" data-testid="message-radio">
          <Icon name="radio" size={12} />
          {t("radio.meta")}
        </span>
      )}
      {row.hasReports && <Icon name="flag" size={13} label={t("messages.reported")} />}
      {row.edit && !row.deleted && (
        <>
          {showEdits ? (
            <button type="button" data-testid="edited" onClick={() => showEdits(row.messageIdHex)}>
              {t("messages.edited")}
            </button>
          ) : (
            <span data-testid="edited">{t("messages.edited")}</span>
          )}
          <span aria-hidden="true">·</span>
        </>
      )}
      <span>{time}</span>
      {mine && mark && markIcon && (
        <span className={byRadio === "confirmed" ? "message-mark-radio" : `message-mark-${state}`} data-testid="delivery">
          <Icon name={markIcon} size={15} label={markLabel} />
        </span>
      )}
    </div>
  );
}

const maxChips = 4;

type Reaction = TimelineRow["message"]["references"]["reactions"]["items"][number];

/** ReactionPills.kt (ReactionPillSurface): the count shows from two on; a single reaction is its emoji alone. */
function chipText(item: Reaction): string {
  const emoji = elided(reactionEmoji(item.emoji), 8);
  return item.count > 1 ? `${emoji} ${item.count}` : emoji;
}

function Reactions({
  reactions,
  onShow,
  onToggle,
}: {
  reactions: TimelineRow["message"]["references"]["reactions"];
  onShow?: () => void;
  onToggle?: (emoji: string) => void;
}) {
  const t = useT();
  const shown = reactions.items.slice(0, maxChips);
  const hidden = reactions.items.length - shown.length + reactions.omittedKinds;
  const chipLabel = (item: Reaction) => t("messages.reaction", { emoji: elided(reactionEmoji(item.emoji), 8), count: item.count });
  if (onToggle && onShow) {
    return (
      <div className="message-reactions" role="group" aria-label={t("messages.reactions", { count: reactions.totalCount })} data-testid="reactions">
        {shown.map((item) => (
          <button
            key={item.emoji}
            type="button"
            className={classes("message-chip", item.viewerReacted && "message-chip-own")}
            aria-pressed={item.viewerReacted}
            data-reaction={item.emoji}
            data-testid="reaction"
            aria-label={chipLabel(item)}
            onClick={() => onToggle(item.emoji)}
          >
            {chipText(item)}
          </button>
        ))}
        {/* Everybody can also be seen by holding a reaction; the keyboard and screen readers have this. */}
        <button
          type="button"
          className={hidden > 0 ? "message-chip" : "message-chip message-chip-who"}
          aria-label={t("messages.who-reacted")}
          data-testid="who-reacted"
          onClick={onShow}
        >
          {hidden > 0 ? `+${hidden}` : <Icon name="users" size={14} />}
        </button>
      </div>
    );
  }
  const chips = (
    <>
      <span className="ui-visually-hidden">{t("messages.reactions", { count: reactions.totalCount })}</span>
      {shown.map((item) => (
        <span
          key={item.emoji}
          className={classes("message-chip", item.viewerReacted && "message-chip-own")}
          role="img"
          aria-label={chipLabel(item)}
        >
          {chipText(item)}
        </span>
      ))}
      {hidden > 0 && <span className="message-chip">+{hidden}</span>}
    </>
  );
  return onShow ? (
    <button type="button" className="message-reactions" data-testid="reactions" onClick={onShow}>
      {chips}
    </button>
  ) : (
    <div className="message-reactions" data-testid="reactions">
      {chips}
    </div>
  );
}
