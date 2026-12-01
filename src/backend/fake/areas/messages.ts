// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/local_submissions.rs, drafts.rs and messages/intents.rs.
import type {
  ChatListRow,
  CommandError,
  DiscardFailedSendOutcome,
  DiscardFailedSendResult,
  LocalSendAcceptance,
  LocalSendStatus,
  MessageDraftAttachmentInput,
  OpenCommandResult,
  OpenError,
  SelectedMessageDraft,
} from "../../backend";
import { isLeft } from "../chats";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { type FakeConversation, type OwnMessage, plain } from "../conversations";

/** A send MDK admitted. */
interface Submission {
  request: string;
  messageIdHex: string;
  status: LocalSendStatus;
}

const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });
const runtimeError = (details: string) => fail({ code: "Runtime", details });
const bytes = (text: string) => new TextEncoder().encode(text).length;
const conflict = fail({ code: "MessageDraftRevisionConflict" });

export const messages = (({ subscriptions, runtime, conversations }: FakeContext) => {
  const submissions = new Map<string, Submission>();

  /** Runs `work` for the scope's account. `userAction`: it brings a suspended runtime back in Rust, so it works then. */
  function inScope<Data>(
    scopeId: string,
    userAction: boolean,
    work: (accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    const available = phase === "running" || (userAction && phase === "suspended");
    if (userAction && !available) return refused({ code: "runtimeUnavailable" });
    const accountIdHex = subscriptions.accountOf(scopeId);
    if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
    return available ? work(accountIdHex) : refused({ code: "runtimeUnavailable" });
  }

  /** The same for one of the account's conversations. */
  function inChat<Data>(
    scopeId: string,
    groupIdHex: string,
    userAction: boolean,
    work: (accountIdHex: string, groupIdHex: string, known: FakeConversation | undefined) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const group = groupIdHex.trim().toLowerCase();
    if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
    return inScope(scopeId, userAction, (accountIdHex) => work(accountIdHex, group, conversations.of(accountIdHex, group)));
  }

  /** The same for the conversation whose draft has or had this revision. */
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

  function sendOwn(accountIdHex: string, groupIdHex: string, request: unknown, own: () => OwnMessage | { error: OpenError }, clientToken: string) {
    return submit(accountIdHex, groupIdHex, clientToken, request, () => {
      const message = own();
      if ("error" in message) return message;
      const messageIdHex = conversations.addOwn(accountIdHex, groupIdHex, message);
      return {
        messageIdHex,
        settle: () => {
          const failed = conversations.publish(accountIdHex, groupIdHex, messageIdHex);
          if (failed === undefined) return completed(messageIdHex);
          // What relays refuse was the engine's before, and MDK notes nothing after that.
          return { type: failed === "refused" ? "engineOwned" : "rejected" };
        },
      };
    });
  }

  return {
    async sendTextWithClientToken(scopeId: string, groupIdHex: string, text: string, tags: string[][], clientToken: string) {
      return inChat(scopeId, groupIdHex, true, (accountIdHex, group) =>
        sendOwn(accountIdHex, group, { text, tags }, () => badTags(tags) ?? { text, tags, clientToken, replyTo: null }, clientToken),
      );
    },

    async replyToMessageWithClientToken(
      scopeId: string,
      groupIdHex: string,
      targetMessageIdHex: string,
      text: string,
      tags: string[][],
      clientToken: string,
    ) {
      const replyTo = parsed(targetMessageIdHex);
      if (typeof replyTo !== "string") return refused(replyTo);
      return inChat(scopeId, groupIdHex, true, (accountIdHex, group) =>
        sendOwn(
          accountIdHex,
          group,
          { text, tags, replyTo },
          () => badReply(text, tags) ?? { text, tags, clientToken, replyTo },
          clientToken,
        ),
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
          const editCount = (target.timeline.edit?.editCount ?? 0) + 1;
          const messageIdHex = (BigInt(`0x${original.messageIdHex}`) ^ (BigInt(editCount) << 200n)).toString(16).padStart(64, "0");
          conversations.change(accountIdHex, group, {
            messages: (known?.messages ?? []).map((message) =>
              message === target
                ? {
                    ...message,
                    timeline: {
                      ...message.timeline,
                      plaintext: content,
                      contentTokens: plain(content),
                      edit: { editCount, latestEditMessageIdHex: messageIdHex, editedAt: target.timeline.timelineAt + editCount },
                    },
                  }
                : message,
            ),
          });
          return { messageIdHex, settle: () => completed(messageIdHex) };
        });
      });
    },

    async sendMessageDraftWithClientToken(scopeId: string, revision: string, clientToken: string) {
      return inDraft(scopeId, revision, true, (accountIdHex, group, known) => {
        const own = (): OwnMessage | { error: OpenError } => {
          const { draft } = known;
          if (draft.revision !== revision) return conflict;
          if (!draft.draft) return fail({ code: "InvalidMessageDraft", details: "draft is empty" });
          if (draft.draft.mediaAttachments.length > 0) {
            return fail({ code: "InvalidMessageDraft", details: "prepared media must match the selected draft" });
          }
          const { content: text, replyToMessageIdHex: replyTo } = draft.draft;
          const bad = replyTo === null ? undefined : badReply(text, []);
          if (bad) return bad;
          conversations.setDraft(accountIdHex, group, null);
          return { text, tags: [], clientToken, replyTo };
        };
        return sendOwn(accountIdHex, group, { revision }, own, clientToken);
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
        // It never goes back, and a message that is gone changes nothing.
        if (!seen || place(id) < place(known.row.lastReadMessageIdHex)) return ok(known.row);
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
  summary: { published: 1, messageIds: [messageIdHex], acceptDisposition: "published", maintenanceDisposition: "ready" },
});

const invalidDraft = (details: string) => fail({ code: "InvalidMessageDraft", details });

/** As `validate_message_tags`; `owned` are the tags MDK makes itself. */
function badTags(tags: string[][], owned: string[] = []): { error: OpenError } | undefined {
  const bad = (details: string): { error: OpenError } => ({ error: { code: "Runtime", details } });
  if (tags.length > 64 || bytes(tags.flat().join("")) > 16 * 1024) return bad("message tags exceed limits");
  for (const [name, target] of tags) {
    if (!name || name === "imeta") return bad("invalid additional message tag");
    if (name === "e" || name === "q") {
      if (target === undefined) return bad("missing message reference");
      if (target.trim() === "") return bad("target message id cannot be empty");
    }
    if (owned.includes(name)) return bad("additional tags cannot replace the event's own reference tags");
  }
  return undefined;
}

function badReply(text: string, tags: string[][]): { error: OpenError } | undefined {
  if (text.trim() === "") return { error: { code: "Runtime", details: "reply requires non-empty text" } };
  return badTags(tags, ["e", "q"]);
}

/** As `message_id` in src-tauri/src/commands/messages.rs. */
function parsed(messageIdHex: string): string | CommandError {
  const id = messageIdHex.trim().toLowerCase();
  if (id === "") return { code: "InvalidHex", details: "message id is required" };
  if (!/^([0-9a-f]{2})+$/.test(id)) return { code: "InvalidHex", details: "invalid hex" };
  if (id.length !== 64) return { code: "InvalidHex", details: `expected 32-byte message id, got ${id.length / 2} bytes` };
  return id;
}
