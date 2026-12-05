// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (send_thread_message) and the NIP-22
// placement of crates/marmot-app/src/messages, as src-tauri/src/conversation/threads_tests.rs pins them.
import type { SendSummary } from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, ok } from "../context";
import { badTags, parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

/** The tags of the thread, which MDK makes from the parent's row. */
const threadTags = ["E", "K", "P", "e", "k"];

export const threads = ((context: FakeContext) => {
  const { conversations } = context;
  const { inChat } = scopedCommands(context);

  return {
    async sendThreadMessage(scopeId: string, groupIdHex: string, parentMessageIdHex: string, text: string, tags: string[][]) {
      const parent = parsedId(parentMessageIdHex);
      if (typeof parent !== "string") return refused(parent);
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (!known) return runtimeError("not found");
        if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex: group });
        const bad = badTags(tags, threadTags);
        if (bad) return refused(bad.error);
        if (text.trim() === "") return runtimeError("invalid app message payload: thread message requires content");
        const target = known.messages.find(({ timeline }) => timeline.messageIdHex === parent);
        if (!target || target.timeline.deleted || target.timeline.sender === "") {
          return runtimeError("invalid app message payload: thread parent is unavailable");
        }
        const root = target.timeline.thread?.rootMessageIdHex ?? parent;
        const id = conversations.addOwn(accountIdHex, group, { text, tags, clientToken: null, replyTo: parent });
        conversations.changeMessage(accountIdHex, group, id, {
          timeline: { kind: 1111, thread: { rootMessageIdHex: root, parentMessageIdHex: parent } },
        });
        // As for a poll: one that relays refused stays, as `local_publish_failed`.
        conversations.publish(accountIdHex, group, id);
        return ok(summaryOf(id));
      });
    },
  };
}) satisfies FakeArea;
