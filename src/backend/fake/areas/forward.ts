// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/conversation/forward/ and api/forward.rs, over MDK v0.19.0's
// `upload_media_with_client_token`.
import type { AttachmentLocalTarget, ForwardResult, ForwardSource, PresentedChatRow } from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { described } from "../kinds";
import { scopedCommands } from "../scoped";
import { ownSends } from "./messages";

/** As `MAX_FORWARDED_BYTES` in conversation/forward/mod.rs. */
const MAX_FORWARDED_BYTES = 50 * 1024 * 1024;

/** As `ForwardedAttachment` in conversation/forward/mod.rs. */
interface ForwardedAttachment {
  target: AttachmentLocalTarget;
  fileName: string;
  mediaType: string;
  dim: string | null;
  thumbhash: string | null;
}

interface ForwardedMessage {
  text: string;
  attachments: ForwardedAttachment[];
}

interface Prepared {
  scopeId: string;
  source: string;
  messages: ForwardedMessage[];
  /** By chat and message. */
  tokens: Map<string, string>;
}

/** As `is_destination` in conversation/forward/destinations.rs. */
function isDestination({ row, presentation }: PresentedChatRow, blocked: ReadonlySet<string>): boolean {
  if (row.archived || row.pendingConfirmation || row.selfMembership !== "member" || row.leaveRequestPending) return false;
  if (row.disbanding || ["disbanded", "unrecoverable", "reinitialized"].includes(row.lifecycleState)) return false;
  const peer = presentation.peerId?.toLowerCase();
  return !(row.conversationKind === "direct" && peer !== undefined && blocked.has(peer));
}

export const forward = ((context: FakeContext) => {
  const { inChat } = scopedCommands(context);
  const { sendOwn } = ownSends(context);
  /** Forwards so far: each is an upload of its own. */
  let uploads = 0;
  /** As `Forwards` in conversation/forward/plan.rs: the latest eight. */
  const prepared = new Map<string, Prepared>();
  let lastId = 0;

  /**
   * As `forward_attachments` in api/forward.rs: the bytes kept here, uploaded anew into the other chat. Each call uploads
   * again, so a token that was used once is refused.
   */
  async function forwardAttachments(
    scopeId: string,
    sourceGroupIdHex: string,
    forwarded: ForwardedAttachment[],
    destinationGroupIdHex: string,
    caption: string | null,
    clientToken: string,
  ) {
    return inChat(scopeId, sourceGroupIdHex, true, (accountIdHex, source) => {
      const kept = forwarded.every(({ target }) => context.attachments.status(accountIdHex, source, target).state === "ready");
      if (!kept) return fail({ code: "InvalidMediaReference", details: "attachment is not kept here" });
      uploads += 1;
      const media = forwarded.map(({ fileName, mediaType, dim, thumbhash }, attachmentIndex) => ({
        type: "accepted" as const,
        attachmentIndex,
        reference: described({
          locators: [],
          ciphertextSha256: uploads.toString(16).padStart(64, "0"),
          plaintextSha256: uploads.toString(16).padStart(64, "0"),
          nonceHex: "44".repeat(12),
          fileName,
          mediaType,
          version: "v2" as const,
          sourceEpoch: "1",
          sourceEpochIdentity: null,
          dim: dim ?? null,
          thumbhash: thumbhash ?? null,
        }),
      }));
      const text = caption?.trim() ? caption : "";
      return inChat(scopeId, destinationGroupIdHex, true, (_, destination) =>
        sendOwn(accountIdHex, destination, { upload: uploads }, () => ({ text, tags: [], clientToken, replyTo: null }), clientToken, media),
      );
    });
  }

  return {
    async forwardDestinations(scopeId: string) {
      const commands = context.commands();
      const ids = await commands.chatListIds(scopeId, { view: "chats", filter: [] });
      if (ids.status === "error") return ids;
      const users = await commands.getBlockedUsers(scopeId);
      if (users.status === "error") return users;
      const blocked = new Set(users.data.map(({ publicKey }) => publicKey.toLowerCase()));
      const chats: PresentedChatRow[] = [];
      for (const id of ids.data) {
        const chat = await commands.presentedChatListRow(scopeId, id);
        if (chat.status === "error") return chat;
        if (chat.data && isDestination(chat.data, blocked)) chats.push(chat.data);
      }
      return ok(chats);
    },

    /** As `plan` in conversation/forward/plan.rs. */
    async prepareForward(scopeId: string, groupIdHex: string, sources: ForwardSource[]) {
      const commands = context.commands();
      const messages: ForwardedMessage[] = [];
      const unavailable: (string | null)[] = [];
      for (const source of sources.slice(0, 30)) {
        const attachments: ForwardedAttachment[] = [];
        let bytes = 0;
        for (const [place, media] of source.media.entries()) {
          if (source.emojiPictures.includes(place)) continue;
          if (media == null || source.sourceMessageIdHex == null) {
            unavailable.push(null);
            continue;
          }
          const { attachmentIndex, fileName, mediaType, dim, thumbhash } = media;
          const target = { messageIdHex: source.messageIdHex, sourceMessageIdHex: source.sourceMessageIdHex, attachmentIndex };
          const answer = await commands.acquireAttachment(scopeId, groupIdHex, target, "explicit", null);
          const count = answer.status === "ok" && answer.data.type === "kept" ? answer.data.byteCount : 0;
          if (count === 0 || bytes + count > MAX_FORWARDED_BYTES) {
            unavailable.push(fileName);
            continue;
          }
          bytes += count;
          attachments.push({ target, fileName, mediaType, dim: dim ?? null, thumbhash: thumbhash ?? null });
        }
        const text = source.text.trim();
        if (text !== "" || attachments.length > 0) messages.push({ text, attachments });
      }
      lastId += 1;
      prepared.set(String(lastId), { scopeId, source: groupIdHex, messages, tokens: new Map() });
      prepared.delete(String(lastId - 8));
      return ok({ forwardId: String(lastId), unavailable, sendable: messages.length > 0 });
    },

    /** As `Prepared::send` in conversation/forward/plan.rs. */
    async sendForward(scopeId: string, forwardId: string, destinations: string[]) {
      const refused = (details: string) => fail({ code: "InvalidMediaReference", details });
      if (destinations.length > 5) return refused("too many chats to forward to");
      const plan = prepared.get(forwardId);
      if (!plan || plan.scopeId !== scopeId) return refused("the forward is no longer prepared");
      const commands = context.commands();
      const result: ForwardResult = { succeeded: [], failed: [] };
      for (const destination of destinations) {
        let went = true;
        for (const [index, { text, attachments }] of plan.messages.entries()) {
          const key = `${destination} ${index}`;
          const token = plan.tokens.get(key) ?? crypto.randomUUID();
          plan.tokens.set(key, token);
          const answer = await (attachments.length === 0
            ? commands.sendTextWithClientToken(scopeId, destination, text, [], token)
            : forwardAttachments(scopeId, plan.source, attachments, destination, text === "" ? null : text, token)
          ).catch(() => null);
          if (answer?.status === "ok") continue;
          const status = await commands.localSendStatus(scopeId, destination, token).catch(() => null);
          if (status?.status === "ok" && status.data !== null && status.data.type !== "rejected") continue;
          went = false;
          break;
        }
        (went ? result.succeeded : result.failed).push(destination);
      }
      return ok(result);
    },
  };
}) satisfies FakeArea;
