// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/messages/intents.rs, runtime/reactions.rs, client/mod.rs (edits
// and deletions) and client/retention.rs, and crates/storage-sqlite/src/app/chat_list.rs (what expired unread) and
// timeline/edits.rs.
import type {
  ChannelId,
  ConversationMessage,
  EmojiGroup,
  ConversationReactions,
  OpenCommandResult,
  ReactionDetails,
  RetentionSweepGroupOutcome,
  RetentionSweepReport,
  SecureDeleteExpiredResult,
  SendSummary,
  TimelineEditHistoryPage,
  TimelineMessageQuery,
  TimelineMessageRecord,
  TimelinePage,
  TimelineUserReaction,
} from "../../backend";
import { isLeft } from "../chats";
import { viewed } from "../content";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import type { FakeConversation } from "../conversations";
import { pressed, type Reaction } from "../reactions";
import { parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";
import { hide, withheldOf } from "../withheld";

/** What the sweep leaves to the next pass, because clocks differ. */
const SKEW_SECONDS = 5;

/** As the core's `emoji_groups`: most first, then by emoji; the account last in each. */
function emojiGroups(read: readonly TimelineUserReaction[], own: string): EmojiGroup[] {
  const senders = new Map<string, string[]>();
  for (const { emoji, sender } of read) {
    if (emoji === "" || sender === "") continue;
    const all = senders.get(emoji) ?? [];
    if (!all.includes(sender)) all.push(sender);
    senders.set(emoji, all);
  }
  const ownLast = (all: string[]) => [...all.filter((id) => id !== own), ...all.filter((id) => id === own)];
  return [...senders]
    .map(([emoji, all]) => ({ emoji, senders: ownLast(all), count: all.length }))
    .sort((a, b) => b.count - a.count || (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0));
}

export const mutations = ((context: FakeContext) => {
  const { conversations, groups, kept, safety, subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);

  const find = (known: FakeConversation | undefined, id: string) =>
    known?.messages.find(({ timeline }) => timeline.messageIdHex === id);

  /** A change of a message the user asked for, in a chat the account is in. */
  function onMessage(
    scopeId: string,
    groupIdHex: string,
    messageIdHex: string,
    work: (accountIdHex: string, group: string, message: ConversationMessage | undefined, id: string) => OpenCommandResult<SendSummary>,
  ): OpenCommandResult<SendSummary> {
    const id = parsedId(messageIdHex);
    if (typeof id !== "string") return refused(id);
    return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
      if (!known) return runtimeError("not found");
      if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex: group });
      return work(accountIdHex, group, find(known, id), id);
    });
  }

  function unreact(accountIdHex: string, group: string, message: ConversationMessage | undefined, emoji: string | null) {
    const items = message?.references.reactions.items ?? [];
    const mine = items.filter((item) => item.viewerReacted && (emoji === null || item.emoji === emoji));
    if (!message || mine.length === 0) return fail({ code: "ReactionNotFound" });
    const left = items.map((item) =>
      mine.includes(item)
        ? {
            ...item,
            count: item.count - 1,
            reactors: item.reactors.filter((reactor) => reactor !== accountIdHex),
            viewerReacted: false,
          }
        : item,
    );
    conversations.changeMessage(accountIdHex, group, message.timeline.messageIdHex, { reactions: tally(left) });
    return ok(summaryOf(conversations.newId(group)));
  }

  /** Removes what expired by `time`, in seconds. */
  function prune(accountIdHex: string, group: string, known: FakeConversation, time: number): number {
    const left = known.messages.filter(({ timeline }) => (timeline.retentionExpiresAt ?? Number.POSITIVE_INFINITY) > time);
    const pruned = known.messages.length - left.length;
    if (pruned > 0) conversations.change(accountIdHex, group, { messages: left });
    return pruned;
  }

  function sweepGroup(accountIdHex: string, groupIdHex: string, known: FakeConversation): RetentionSweepGroupOutcome {
    const now = Math.floor(Date.now() / 1000);
    const expiries = known.messages.map(({ timeline }) => timeline.retentionExpiresAt ?? Number.POSITIVE_INFINITY);
    const expired = expiries.filter((at) => at <= now);
    const waits = expired.some((at) => at > now - SKEW_SECONDS);
    const outcome = { groupIdHex, prunedMessages: 0, secretsDeleted: 0, mediaCiphertextSha256: [], failureKind: null };
    if (waits) return { ...outcome, status: "deferredClockSkew" };
    if (hasExpiredUnread(known, now)) return { ...outcome, status: "deferredUnread" };
    if (expired.length === 0) return { ...outcome, status: "noExpiredMessages" };
    return { ...outcome, status: "pruned", prunedMessages: prune(accountIdHex, groupIdHex, known, now) };
  }

  return {
    async editMessage(scopeId: string, groupIdHex: string, targetMessageIdHex: string, content: string) {
      return onMessage(scopeId, groupIdHex, targetMessageIdHex, (accountIdHex, group, message, id) => {
        const { sender, kind, deleted, invalidationStatus } = message?.timeline ?? {};
        if (content.trim() === "") return runtimeError("edit requires non-empty content");
        // A send that failed can still be published, so it is edited. Other invalid messages are not.
        const valid = invalidationStatus === null || invalidationStatus === "local_publish_failed";
        if (!message || sender !== accountIdHex || kind !== 9 || deleted || !valid) {
          return fail({ code: "InvalidEditTarget" });
        }
        return ok(summaryOf(conversations.edit(accountIdHex, group, id, content)));
      });
    },

    async hideMessage(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsedId(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<null>(scopeId, groupIdHex, true, (accountIdHex, group) => {
        hide(kept.hidden, accountIdHex, group, id);
        // The windows of the chat are sent again.
        conversations.change(accountIdHex, group, {});
        return ok(null);
      });
    },

    async deleteMessage(scopeId: string, groupIdHex: string, targetMessageIdHex: string) {
      return onMessage(scopeId, groupIdHex, targetMessageIdHex, (accountIdHex, group, message, id) => {
        const row = message?.timeline;
        const available = row?.kind === 9 && row.invalidationStatus === null;
        const admin = groups.of(accountIdHex).find((one) => one.groupIdHex === group)?.adminIds.includes(accountIdHex);
        // An admin removes as an admin, their own message too.
        const byAdmin = available && admin === true;
        if (row && !byAdmin && row.sender !== accountIdHex) {
          return runtimeError(
            "invalid app message payload: an available chat message and group admin authority are required to remove " +
              "another account's content",
          );
        }
        const deletion = conversations.newId(group);
        conversations.changeMessage(accountIdHex, group, id, {
          timeline: {
            deleted: true,
            deletionSource: byAdmin ? "admin" : "author",
            deletedByMessageIdHex: deletion,
            sticker: null,
          },
          reactions: tally([]),
        });
        return ok(summaryOf(deletion));
      });
    },

    async reactToMessage(scopeId: string, groupIdHex: string, targetMessageIdHex: string, emoji: string) {
      return onMessage(scopeId, groupIdHex, targetMessageIdHex, (accountIdHex, group, message, id) => {
        if (emoji.trim() === "" || [...emoji].length > 64 || /\p{Cc}/u.test(emoji)) {
          return runtimeError("invalid reaction content");
        }
        const reaction = conversations.newId(group);
        if (message && !message.timeline.deleted) {
          const { items } = message.references.reactions;
          const known = items.find((item) => item.emoji === emoji) ?? {
            emoji,
            count: 0,
            reactors: [],
            viewerReacted: false,
            reactionMessageIdHex: reaction,
          };
          const added = known.viewerReacted
            ? known
            : { ...known, count: known.count + 1, reactors: [...known.reactors, accountIdHex], viewerReacted: true };
          const others = items.filter((item) => item.emoji !== emoji);
          conversations.changeMessage(accountIdHex, group, id, { reactions: tally([...others, added]) });
        }
        return ok(summaryOf(reaction));
      });
    },

    async unreactFromMessage(scopeId: string, groupIdHex: string, targetMessageIdHex: string) {
      return onMessage(scopeId, groupIdHex, targetMessageIdHex, (accountIdHex, group, message) =>
        unreact(accountIdHex, group, message, null),
      );
    },

    async unreactFromMessageMatching(scopeId: string, groupIdHex: string, targetMessageIdHex: string, emoji: string) {
      return onMessage(scopeId, groupIdHex, targetMessageIdHex, (accountIdHex, group, message) =>
        unreact(accountIdHex, group, message, emoji),
      );
    },

    async retryGroupConvergence(scopeId: string, groupIdHex: string) {
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return runtimeError("not found");
        const parked = groups.of(accountIdHex).some((one) => one.groupIdHex === group && one.lifecycle.convergenceParked);
        if (parked) groups.setGroupLifecycle(accountIdHex, group, { convergenceParked: false });
        // What the fake sends is published by itself, so nothing is pending.
        return ok({ ...summaryOf(""), published: 0, messageIds: [] });
      });
    },

    async messageReactions(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsedId(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<TimelineUserReaction[]>(scopeId, groupIdHex, false, (_, group, known) => {
        const message = find(known, id);
        if (!message || message.timeline.deleted || message.timeline.invalidationStatus !== null) return ok([]);
        return ok(
          message.references.reactions.items.flatMap((item) =>
            item.reactors.map((sender) => ({
              reactionMessageIdHex: item.reactionMessageIdHex ?? conversations.newId(group),
              targetMessageIdHex: id,
              sender,
              emoji: item.emoji,
              reactedAt: message.timeline.timelineAt + 60,
            })),
          ),
        );
      });
    },

    /**
     * As the core's (conversation/mutations/reactors.rs): read when opened and whenever the chat changes; the fake's rows
     * have the account's reactions at once.
     */
    async openReactionDetails(scopeId: string, groupIdHex: string, messageIdHex: string, channel: ChannelId) {
      let shown: ReactionDetails = { type: "loading" };
      const opened = subscriptions.openSubscription(scopeId, channel, shown, 1);
      if (opened.status !== "ok") return opened;
      const { subId } = opened.data;
      const group = groupIdHex.trim().toLowerCase();
      const isOpen = () => subscriptions.openSubscriptions().some((open) => open.subId === subId);
      const read = async () => {
        if (!isOpen()) return;
        const answer = await context.commands().messageReactions(scopeId, groupIdHex, messageIdHex);
        if (!isOpen()) return;
        let next: ReactionDetails;
        if (answer.status === "ok") {
          const own = subscriptions.accountOf(scopeId) ?? "";
          const groups = emojiGroups(answer.data, own);
          next = groups.length > 0 ? { type: "details", groups, refreshFailed: false } : { type: "empty" };
        } else if (shown.type === "details") next = { ...shown, refreshFailed: true };
        else next = { type: "failed", error: answer.error };
        if (JSON.stringify(next) === JSON.stringify(shown)) return;
        shown = next;
        subscriptions.sendUpdate(subId, { latest: () => shown });
      };
      conversations.onChange((_, changed) => {
        if (changed === group) void read();
      });
      void read();
      return opened;
    },

    async messageEditHistory(
      scopeId: string,
      groupIdHex: string,
      targetMessageIdHex: string,
      beforeEditedAt: number | null,
      beforeMessageIdHex: string | null,
      limit: number,
    ) {
      const id = parsedId(targetMessageIdHex);
      if (typeof id !== "string") return refused(id);
      if ((beforeEditedAt === null) !== (beforeMessageIdHex === null)) {
        return runtimeError("edit cursor requires timestamp and id");
      }
      return inChat<TimelineEditHistoryPage>(scopeId, groupIdHex, false, (accountIdHex, _, known) => {
        if (limit < 1 || limit > 100) return runtimeError("edit history limit must be 1..=100");
        const gone = find(known, id)?.timeline.deleted ?? true;
        const all = gone ? [] : conversations.editsOf(accountIdHex, id);
        const cursor = all.findIndex((version) => version.messageIdHex === beforeMessageIdHex);
        const versions = cursor < 0 ? all : all.slice(0, cursor);
        return ok({ versions: versions.slice(-limit), hasMoreBefore: versions.length > limit });
      });
    },

    async timelineMessages(scopeId: string, query: TimelineMessageQuery) {
      const { groupIdHex, search, sender, since, until, before, beforeMessageId, after, afterMessageId } = query;
      const group = groupIdHex?.trim().toLowerCase();
      if (group && !/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
      return inScope<TimelinePage>(scopeId, false, (accountIdHex) => {
        const cursors = [before, beforeMessageId, after, afterMessageId].map((value) => value != null);
        if (cursors[0] !== cursors[1] || cursors[2] !== cursors[3] || (cursors[0] && cursors[2])) {
          return runtimeError("invalid timeline cursor");
        }
        const needle = search?.trim().toLowerCase() ?? "";
        const searched = group ? [group] : groups.of(accountIdHex).map((known) => known.groupIdHex);
        const matching = searched
          .flatMap((id) => conversations.of(accountIdHex, id)?.messages ?? [])
          .map(({ timeline }) => timeline)
          .filter((row) => !needle || (!row.deleted && row.plaintext.toLowerCase().includes(needle)))
          .filter((row) => !sender || row.sender === sender)
          .filter((row) => row.timelineAt >= (since ?? 0) && row.timelineAt <= (until ?? Number.POSITIVE_INFINITY));
        if (!group) matching.sort((a, b) => a.timelineAt - b.timelineAt || (a.messageIdHex < b.messageIdHex ? -1 : 1));
        const limit = Math.min(query.limit ?? 50, 200);
        const cursorId = beforeMessageId ?? afterMessageId;
        const cursor = matching.findIndex((row) => row.messageIdHex === cursorId);
        if (cursorId != null && cursor < 0) return runtimeError("cursor is not retained");
        // Without what the account does not see; `oldest` says where the page began.
        const withheld = withheldOf(kept.hidden, safety, accountIdHex);
        const page = (read: TimelineMessageRecord[], hasMoreBefore: boolean, hasMoreAfter: boolean) =>
          ok<TimelinePage>({
            messages: read
              .filter((row) => !withheld.hides(row.groupIdHex, row.messageIdHex, row.sender))
              .map((row) => viewed(row, accountIdHex)),
            hasMoreBefore,
            hasMoreAfter,
            oldest: read[0] ? { timelineAt: read[0].timelineAt, messageIdHex: read[0].messageIdHex } : null,
          });
        if (afterMessageId != null) {
          const rows = matching.slice(cursor + 1);
          return page(rows.slice(0, limit), true, rows.length > limit);
        }
        const rows = cursor < 0 ? matching : matching.slice(0, cursor);
        return page(rows.slice(-limit), rows.length > limit, cursor >= 0);
      });
    },

    async timelineMessage(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsedId(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<TimelineMessageRecord | null>(scopeId, groupIdHex, false, (accountIdHex, group, known) => {
        const row = find(known, id)?.timeline;
        const withheld = withheldOf(kept.hidden, safety, accountIdHex);
        return ok(row && !withheld.hides(group, row.messageIdHex, row.sender) ? viewed(row, accountIdHex) : null);
      });
    },

    async updateMessageRetention(scopeId: string, groupIdHex: string, disappearingMessageSecs: number) {
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group) => {
        const known = groups.of(accountIdHex).find((one) => one.groupIdHex === group);
        if (!known) return refused({ code: "UnknownGroup", groupIdHex: group });
        if (!known.adminIds.includes(accountIdHex)) return refused({ code: "NotGroupAdmin", groupIdHex: group });
        const advisory = groups.advisoryRefusal(accountIdHex, known);
        if (advisory) return refused(advisory);
        groups.change(accountIdHex, group, { disappearingMessageSecs, epoch: known.epoch + 1 });
        return ok(summaryOf(conversations.newId(group)));
      });
    },

    async secureDeleteExpired(scopeId: string, groupIdHex: string) {
      return inChat<SecureDeleteExpiredResult>(scopeId, groupIdHex, false, (accountIdHex, group, known) => {
        if (!known) return refused({ code: "UnknownGroup", groupIdHex: group });
        const prunedMessages = prune(accountIdHex, group, known, Math.floor(Date.now() / 1000));
        return ok({ prunedMessages, secretsDeleted: 0, mediaCiphertextSha256: [], erasurePending: false });
      });
    },

    async sweepExpiredRetention(scopeId: string) {
      return inScope<RetentionSweepReport>(scopeId, false, (accountIdHex) => {
        const swept = groups.of(accountIdHex).flatMap(({ groupIdHex, disappearingMessageSecs }) => {
          const known = conversations.of(accountIdHex, groupIdHex);
          return known && disappearingMessageSecs > 0 ? [sweepGroup(accountIdHex, groupIdHex, known)] : [];
        });
        return ok({ groups: swept });
      });
    },
  };
}) satisfies FakeArea;

/**
 * Whether an expired message is after the last one that was read, or whether anything received expired when none was. The
 * row's count does not say: messages that tests receive are not in it.
 */
function hasExpiredUnread({ row, messages }: FakeConversation, now: number): boolean {
  const { lastReadMessageIdHex: lastId, lastReadTimelineAt: lastAt } = row;
  const received = messages
    .map(({ timeline }) => timeline)
    .filter(({ direction, retentionExpiresAt }) => direction === "received" && (retentionExpiresAt ?? Number.POSITIVE_INFINITY) <= now);
  if (lastId === null || lastAt === null) return received.length > 0;
  return received.some(
    ({ kind, deleted, invalidationStatus, timelineAt, messageIdHex }) =>
      (kind === 9 || kind === 1068) &&
      !deleted &&
      invalidationStatus === null &&
      (timelineAt > lastAt || (timelineAt === lastAt && messageIdHex > lastId)),
  );
}

function tally(items: readonly Reaction[]): ConversationReactions {
  const left = items.filter((item) => item.count > 0);
  left.sort((a, b) => b.count - a.count);
  return pressed({
    totalCount: left.reduce((sum, item) => sum + item.count, 0),
    totalKinds: left.length,
    items: left,
    omittedKinds: 0,
  });
}
