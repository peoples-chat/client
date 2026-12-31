// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/local_submissions.rs, drafts.rs and messages/intents.rs.
import type {
  ChatListRow,
  DiscardFailedSendOutcome,
  DiscardFailedSendResult,
  LocalSendAcceptance,
  LocalSendStatus,
  MediaAttachmentOutcome,
  MessageDraftAttachmentInput,
  OpenCommandResult,
  OpenError,
  RetryOutcome,
  SelectedMessageDraft,
} from "../../backend";
import { isLeft } from "../chats";
import { composerCommands } from "../composer";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import type { FakeConversation, OwnMessage } from "../conversations";
import { badTags, bytes, parsedId as parsed, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

/** A send MDK admitted. */
interface Submission {
  request: string;
  messageIdHex: string;
  status: LocalSendStatus;
}

const conflict = fail({ code: "MessageDraftRevisionConflict" });

const sendsByContext = new WeakMap<FakeContext, ReturnType<typeof createOwnSends>>();

/** MDK's local submissions of one fake, shared by the areas that send (`messages`, `forward`). */
export function ownSends(context: FakeContext) {
  let sends = sendsByContext.get(context);
  if (!sends) {
    sends = createOwnSends(context);
    sendsByContext.set(context, sends);
  }
  return sends;
}

function createOwnSends(context: FakeContext) {
  const { conversations } = context;
  const submissions = new Map<string, Submission>();

  /** Admits what a token stands for, or answers as the first time. */
  function submit(
    accountIdHex: string,
    groupIdHex: string,
    clientToken: string,
    request: unknown,
    admit: () => { messageIdHex: string; settle: () => LocalSendStatus } | { error: OpenError },
  ): OpenCommandResult<LocalSendAcceptance> {
    if (clientToken === "" || bytes(clientToken) > 128) return runtimeError("client token must contain 1 to 128 UTF-8 bytes");
    const key = keyOf(accountIdHex, groupIdHex, clientToken);
    const text = JSON.stringify(request);
    const existing = submissions.get(key);
    if (existing) {
      if (existing.request !== text) return runtimeError("client token is already bound to another submission");
      if (existing.status.type === "rejected") {
        return runtimeError("client token belongs to a rejected submission; use a new token");
      }
      return ok({ clientToken, messageIdHex: existing.messageIdHex });
    }
    const known = conversations.of(accountIdHex, groupIdHex);
    if (!known) return refused({ code: "Runtime", details: "not found" });
    if (isLeft(known.row)) return refused({ code: "GroupRemoved", groupIdHex });
    const admitted = admit();
    if ("error" in admitted) return refused(admitted.error);
    const submission: Submission = { request: text, messageIdHex: admitted.messageIdHex, status: { type: "queued" } };
    submissions.set(key, submission);
    // MDK publishes it by itself, soon after it answered.
    setTimeout(() => {
      submission.status = admitted.settle();
    }, 0);
    return ok({ clientToken, messageIdHex: admitted.messageIdHex });
  }

  function sendOwn(
    accountIdHex: string,
    groupIdHex: string,
    request: unknown,
    own: () => OwnMessage | { error: OpenError },
    clientToken: string,
    media: MediaAttachmentOutcome[] = [],
  ) {
    return submit(accountIdHex, groupIdHex, clientToken, request, () => {
      const message = own();
      if ("error" in message) return message;
      const messageIdHex = conversations.addOwn(accountIdHex, groupIdHex, message);
      if (media.length > 0) conversations.changeMessage(accountIdHex, groupIdHex, messageIdHex, { timeline: { media } });
      return {
        messageIdHex,
        settle: () => {
          // Without a relay MDK keeps it and publishes it later; a short text may go by radio meanwhile.
          if (!context.radio.internet()) {
            context.radio.sentOffline(accountIdHex, groupIdHex, messageIdHex, () =>
              conversations.publish(accountIdHex, groupIdHex, messageIdHex),
            );
            return completed(messageIdHex);
          }
          const failed = conversations.publish(accountIdHex, groupIdHex, messageIdHex);
          if (failed === undefined) return completed(messageIdHex);
          // What relays refuse was the engine's before, and MDK notes nothing after that.
          return { type: failed === "refused" ? "engineOwned" : "rejected" };
        },
      };
    });
  }

  return { submissions, submit, sendOwn };
}

export const messages = ((context: FakeContext) => {
  const { conversations } = context;
  const { inScope, inChat } = scopedCommands(context);
  const { submissions, submit, sendOwn } = ownSends(context);

  /** Runs `work` for the conversation whose draft has or had this revision. */
  function inDraft<Data>(
    scopeId: string,
    revision: string,
    userAction: boolean,
    work: (accountIdHex: string, groupIdHex: string, known: FakeConversation) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return inScope(scopeId, userAction, (accountIdHex) => {
      const groupIdHex = conversations.groupOfDraft(accountIdHex, revision) ?? "";
      const known = conversations.of(accountIdHex, groupIdHex);
      return known ? work(accountIdHex, groupIdHex, known) : conflict;
    });
  }

  return {
    ...composerCommands(context),

    async sendTextWithClientToken(scopeId: string, groupIdHex: string, text: string, tags: string[][], clientToken: string) {
      return inChat(scopeId, groupIdHex, true, (accountIdHex, group) =>
        sendOwn(accountIdHex, group, { text, tags }, () => badTags(tags) ?? { text, tags, clientToken, replyTo: null }, clientToken),
      );
    },

    async editLocalMessageWithClientToken(
      scopeId: string,
      groupIdHex: string,
      originalClientToken: string,
      content: string,
      tags: string[][],
      editClientToken: string,
    ) {
      return inChat(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        if (originalClientToken === "" || bytes(originalClientToken) > 128 || originalClientToken === editClientToken) {
          return runtimeError("invalid original client token for pending edit");
        }
        return submit(accountIdHex, group, editClientToken, { originalClientToken, content, tags }, () => {
          const original = submissions.get(keyOf(accountIdHex, group, originalClientToken));
          if (!original) return { error: { code: "Runtime", details: "original local send was not found" } };
          if (original.status.type === "rejected") {
            return { error: { code: "Runtime", details: "original local send was rejected" } };
          }
          const target = known?.messages.find(({ timeline }) => timeline.messageIdHex === original.messageIdHex);
          if (!target) return { error: { code: "Runtime", details: "original local message is unavailable" } };
          const bad = badTags(tags, ["e"]);
          if (bad) return bad;
          if (content.trim() === "") return { error: { code: "Runtime", details: "edit requires non-empty content" } };
          const messageIdHex = conversations.edit(accountIdHex, group, original.messageIdHex, content);
          return { messageIdHex, settle: () => completed(messageIdHex) };
        });
      });
    },

    async localSendStatus(scopeId: string, groupIdHex: string, clientToken: string) {
      return inChat<LocalSendStatus | null>(scopeId, groupIdHex, false, (accountIdHex, group) =>
        ok(submissions.get(keyOf(accountIdHex, group, clientToken))?.status ?? null),
      );
    },

    async discardFailedSend(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsed(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<DiscardFailedSendResult>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        const failed = known?.messages.find(
          ({ timeline }) => timeline.messageIdHex === id && timeline.invalidationStatus === "local_publish_failed",
        );
        let outcome: DiscardFailedSendOutcome = "notFailedSend";
        if (failed) outcome = conversations.discardsHeld() ? "stillSending" : "discarded";
        if (outcome === "discarded") {
          conversations.removeFrom(accountIdHex, group, id);
          // Its token goes with it.
          const { clientToken } = failed?.timeline ?? {};
          if (clientToken) submissions.delete(keyOf(accountIdHex, group, clientToken));
        }
        return ok({ outcome, mediaCiphertextSha256: [], erasurePending: false });
      });
    },

    /** As `retry_failed_send` (conversation/messages/retry.rs): up to six attempts, 2.5 s apart. */
    async retryFailedSend(scopeId: string, groupIdHex: string, messageIdHex: string): Promise<OpenCommandResult<RetryOutcome>> {
      const id = parsed(messageIdHex);
      if (typeof id !== "string") return refused(id);
      const { retried, retries } = context.outgoing;
      let place: { accountIdHex: string; group: string } | null = null;
      const begun = inChat<RetryOutcome>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        const row = known?.messages.find(({ timeline }) => timeline.messageIdHex === id)?.timeline;
        if (!row) return ok({ outcome: "gone" });
        if ((row.delivery !== "failed" && row.delivery !== "sending") || retried.has(id)) return ok({ outcome: "unchanged" });
        retried.set(id, "sending");
        place = { accountIdHex, group };
        return ok({ outcome: "unchanged" });
      });
      if (place === null) return begun;
      const { accountIdHex, group }: { accountIdHex: string; group: string } = place;
      const tell = () => {
        for (const listener of context.outgoing.changed) listener(accountIdHex, group);
      };
      tell();
      let delivered = false;
      for (let attempt = 0; attempt < 6 && !delivered; attempt += 1) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2500));
        if (retries.held) await new Promise<void>((resolve) => retries.waiting.push(resolve));
        if (retries.delivers > 0) {
          retries.delivers -= 1;
          conversations.changeMessage(accountIdHex, group, id, { timeline: { invalidationStatus: null, sourceMessageIdHex: id } });
          delivered = true;
        }
      }
      if (delivered) retried.set(id, "sent");
      else retried.delete(id);
      tell();
      return ok(delivered ? { outcome: "delivered" } : { outcome: "failed", error: null });
    },

    async selectedMessageDraft(scopeId: string, groupIdHex: string) {
      return inChat<SelectedMessageDraft>(scopeId, groupIdHex, false, (_, group, known) =>
        known ? ok(known.draft) : refused({ code: "UnknownGroup", groupIdHex: group }),
      );
    },

    async saveMessageDraftInputsIfRevision(
      scopeId: string,
      revision: string,
      content: string,
      replyToMessageIdHex: string | null,
      mediaAttachments: MessageDraftAttachmentInput[],
    ) {
      const reply = replyToMessageIdHex?.trim() ? parsed(replyToMessageIdHex) : null;
      if (reply !== null && typeof reply !== "string") return refused(reply);
      return inDraft<SelectedMessageDraft>(scopeId, revision, false, (accountIdHex, group, known) => {
        const ids = mediaAttachments.map(({ id }) => id);
        if (ids.some((id) => id.trim() === "")) return invalidDraft("attachment id must not be empty");
        if (new Set(ids).size < ids.length) return invalidDraft("attachment ids must be unique");
        if (known.draft.revision !== revision) return conflict;
        const held = known.draft.draft?.mediaAttachments ?? [];
        const retained = mediaAttachments
          .filter(({ type }) => type === "retained")
          .map(({ id }) => held.find((attachment) => attachment.id === id));
        if (retained.includes(undefined)) return invalidDraft("retained attachment is not in the draft");
        const now = Date.now();
        return ok(
          conversations.setDraft(accountIdHex, group, {
            groupIdHex: group,
            content,
            replyToMessageIdHex: reply,
            mediaAttachments: [
              ...retained.filter((attachment) => attachment !== undefined),
              ...held.filter(({ id }) => !ids.includes(id)),
            ],
            createdAtMs: known.draft.draft?.createdAtMs ?? now,
            updatedAtMs: now,
          }),
        );
      });
    },

    async clearMessageDraftIfRevision(scopeId: string, revision: string) {
      return inDraft<SelectedMessageDraft>(scopeId, revision, false, (accountIdHex, group, known) => {
        return known.draft.revision === revision ? ok(conversations.setDraft(accountIdHex, group, null)) : conflict;
      });
    },

    async markTimelineMessageRead(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsed(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<ChatListRow | null>(scopeId, groupIdHex, false, (accountIdHex, group, known) => {
        if (!known) return ok(null);
        const place = (wanted: string | null) => known.messages.findIndex(({ timeline }) => timeline.messageIdHex === wanted);
        const seen = known.messages[place(id)];
        // It never goes back, and a message that is gone moves nothing; the user's own mark is cleared all the same.
        if (!seen || place(id) < place(known.row.lastReadMessageIdHex)) {
          if (known.row.manuallyMarkedUnread) {
            conversations.change(accountIdHex, group, { row: { ...known.row, manuallyMarkedUnread: false } });
          }
          return ok(known.row);
        }
        const later = known.messages.slice(place(id) + 1).filter(({ timeline }) => timeline.direction === "received");
        const unreadCount = Math.min(known.row.unreadCount, later.length);
        const unreadMentionCount = Math.min(known.row.unreadMentionCount, unreadCount);
        const row: ChatListRow = {
          ...known.row,
          unreadCount,
          hasUnread: unreadCount > 0,
          manuallyMarkedUnread: false,
          unreadMentionCount,
          unreadMention: unreadMentionCount > 0,
          firstUnreadMessageIdHex: later.at(later.length - unreadCount)?.timeline.messageIdHex ?? null,
          lastReadMessageIdHex: id,
          lastReadTimelineAt: seen.timeline.timelineAt,
        };
        conversations.change(accountIdHex, group, { row });
        return ok(row);
      });
    },
  };
}) satisfies FakeArea;

const keyOf = (accountIdHex: string, groupIdHex: string, token: string) => `${accountIdHex} ${groupIdHex} ${token}`;

const completed = (messageIdHex: string): LocalSendStatus => ({
  type: "completed",
  summary: summaryOf(messageIdHex),
});

const invalidDraft = (details: string) => fail({ code: "InvalidMessageDraft", details });

