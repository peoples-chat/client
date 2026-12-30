// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/conversation/search/mod.rs, after whitenoise-mac/whitenoise-mac/Core/
// WorkspaceState+GlobalMessageSearch.swift: every word in order, chat messages that stand, the newest 50 of all chats.
import type { ConversationSearchMatch, MessageSearchHit, TimelineMessageRecord } from "../../backend";
import { isSearchableRecord, matchesSearchable, searchableText } from "../../../features/search/text";
import { type FakeArea, type FakeContext, ok } from "../context";
import { refused, scopedCommands } from "../scoped";
import { withheldOf } from "../withheld";

/** A search of all messages keeps this many of the newest matches. */
const RESULT_LIMIT = 50;

const groupHex = (value: string) => {
  const group = value.trim().toLowerCase();
  return /^([0-9a-f]{2}){1,1024}$/.test(group) ? group : null;
};

const folded = (words: string[]) => words.map(searchableText).filter((word) => word !== "");

const found = (record: TimelineMessageRecord, words: string[]) =>
  isSearchableRecord(record) &&
  record.plaintext.trim() !== "" &&
  matchesSearchable(searchableText(record.plaintext), words);

const newestFirst = (a: TimelineMessageRecord, b: TimelineMessageRecord) =>
  b.timelineAt - a.timelineAt || (a.messageIdHex < b.messageIdHex ? 1 : a.messageIdHex > b.messageIdHex ? -1 : 0);

export const search = ((context: FakeContext) => {
  const { conversations, kept, safety } = context;
  const { inScope, inChat } = scopedCommands(context);
  /** What the account sees of a chat: what it does not is never found (conversation/withheld.rs). */
  const records = (accountIdHex: string, group: string) => {
    const withheld = withheldOf(kept.hidden, safety, accountIdHex);
    return (conversations.of(accountIdHex, group)?.messages ?? [])
      .map(({ timeline }) => timeline)
      .filter((row) => !withheld.hides(group, row.messageIdHex, row.sender));
  };

  return {
    async searchMessages(scopeId: string, groupIdsHex: string[], words: string[]) {
      const groups = groupIdsHex.map(groupHex);
      if (groups.includes(null)) return refused({ code: "InvalidHex", details: "invalid hex" });
      return inScope<MessageSearchHit[]>(scopeId, false, (accountIdHex) => {
        const query = folded(words);
        if (query.length === 0) return ok([]);
        const hits = [...new Set(groups as string[])]
          .flatMap((group) => records(accountIdHex, group))
          .filter((record) => found(record, query))
          .sort(newestFirst)
          .slice(0, RESULT_LIMIT);
        return ok(
          hits.map(({ groupIdHex, messageIdHex, sender, timelineAt, plaintext }) => ({
            groupIdHex,
            messageIdHex,
            sender,
            timelineAt,
            plaintext,
          })),
        );
      });
    },

    async conversationSearchMatches(scopeId: string, groupIdHex: string, words: string[]) {
      return inChat<ConversationSearchMatch[]>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const query = folded(words);
        if (query.length === 0) return ok([]);
        const matching = records(accountIdHex, group).filter((record) => found(record, query));
        return ok(matching.map(({ messageIdHex, sender }) => ({ messageIdHex, sender })));
      });
    },
  };
}) satisfies FakeArea;
