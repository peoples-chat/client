// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/MessageForwarding.swift (MessageForwardPlan.make,
// forwardedAttachment), Features/Forwarding/MessageForwardViewModel.swift (send, and the live sendText that asks
// localSendStatus) and whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (forwardDestinations,
// forwardMessages: one chat after the other, so that one failing cancels none of the others)
// Where a forward can go, what it sends, and sending it.
import type { Backend, ForwardedAttachment, PresentedChatRow, TimelineMessageRecord } from "../../../backend/backend";
import { acquireAttachment } from "../../../backend/attachments";
import { unwrap } from "../../../backend/call";
import type { Translate } from "../../../i18n";
import { singleLine } from "../../chats/text";
import { contentMedia, type ForwardedMessage, type ForwardPlan, isDestination, maxForwardedBytes } from "./rules";

/** The chats a forward can go to, in the order of the list. */
export async function loadDestinations(backend: Backend, scopeId: string): Promise<PresentedChatRow[]> {
  const { commands } = backend;
  const [ids, blocked] = await Promise.all([
    unwrap(commands.chatListIds(scopeId, { view: "chats", filter: [] })),
    unwrap(commands.getBlockedUsers(scopeId)),
  ]);
  const keys = new Set(blocked.map(({ publicKey }) => publicKey.toLowerCase()));
  const rows: (PresentedChatRow | null)[] = [];
  // A few at a time: a long list is not asked for all at once.
  for (let start = 0; start < ids.length; start += 8) {
    const part = ids.slice(start, start + 8);
    rows.push(...(await Promise.all(part.map((id) => unwrap(commands.presentedChatListRow(scopeId, id))))));
  }
  return rows.flatMap((row) => (row && isDestination(row, keys) ? [row] : []));
}

/** Of one attachment. */
const nameOf = (fileName: string | null | undefined, t: Translate) => singleLine(fileName ?? "", 255) ?? t("forward.attachment");

/**
 * Gets every attachment of the messages before anything is sent, downloading what is not kept here. A message whose text is
 * blank and whose every attachment is unavailable sends nothing; a caption whose attachments are all unavailable is sent as
 * text.
 */
export async function makePlan(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  rows: readonly TimelineMessageRecord[],
  t: Translate,
  signal?: AbortSignal,
): Promise<ForwardPlan> {
  const messages: ForwardedMessage[] = [];
  const unavailable: string[] = [];
  for (const row of rows) {
    const attachments: ForwardedAttachment[] = [];
    let bytes = 0;
    for (const outcome of contentMedia(row)) {
      signal?.throwIfAborted();
      if (outcome.type === "rejected" || row.sourceMessageIdHex === null) {
        unavailable.push(outcome.type === "rejected" ? t("forward.attachment") : nameOf(outcome.reference.fileName, t));
        continue;
      }
      const { reference, attachmentIndex } = outcome;
      const target = { messageIdHex: row.messageIdHex, sourceMessageIdHex: row.sourceMessageIdHex, attachmentIndex };
      try {
        const { byteCount } = await acquireAttachment(backend, { scopeId, groupIdHex, target }, reference.mediaType, "explicit", { signal });
        if (byteCount === 0 || bytes + byteCount > maxForwardedBytes) throw new Error("not forwardable");
        bytes += byteCount;
        const { fileName, mediaType, dim, thumbhash } = reference;
        attachments.push({ target, fileName, mediaType, dim, thumbhash });
      } catch {
        signal?.throwIfAborted();
        unavailable.push(nameOf(reference.fileName, t));
      }
    }
    const text = row.plaintext.trim();
    if (text !== "" || attachments.length > 0) messages.push({ text, attachments });
  }
  return { messages, unavailable };
}

/** How a forward went: the chats that have everything, and those that do not. */
export interface ForwardResult {
  succeeded: string[];
  failed: string[];
}

/**
 * A token for each message to each chat, the same while the forward is open: sent again after a failure, what already went
 * is not sent twice.
 */
export function tokenBook(make: () => string = () => crypto.randomUUID()) {
  const tokens = new Map<string, string>();
  return (groupIdHex: string, index: number) => {
    const key = `${groupIdHex} ${index}`;
    const known = tokens.get(key);
    if (known) return known;
    const token = make();
    tokens.set(key, token);
    return token;
  };
}

/** MDK may have taken a message whose call failed, as when it was cut off. It is asked by the token before that counts. */
async function wasTaken(backend: Backend, scopeId: string, groupIdHex: string, token: string): Promise<boolean> {
  const answer = await backend.commands.localSendStatus(scopeId, groupIdHex, token).catch(() => null);
  if (answer?.status !== "ok" || answer.data === null) return false;
  return answer.data.type !== "rejected";
}

/**
 * Sends the plan to each chat, one after the other, its messages in their order: text as text, attachments with the text
 * as their caption. A chat stops at its first failure; the others go on.
 */
export async function sendPlan(
  backend: Backend,
  scopeId: string,
  sourceGroupIdHex: string,
  plan: ForwardPlan,
  destinations: readonly string[],
  tokenOf: (groupIdHex: string, index: number) => string,
): Promise<ForwardResult> {
  const { commands } = backend;
  const succeeded: string[] = [];
  const failed: string[] = [];
  for (const destination of destinations) {
    let ok = true;
    for (const [index, { text, attachments }] of plan.messages.entries()) {
      const token = tokenOf(destination, index);
      const answer = await (attachments.length === 0
        ? commands.sendTextWithClientToken(scopeId, destination, text, [], token)
        : commands.forwardAttachments(scopeId, sourceGroupIdHex, attachments, destination, text === "" ? null : text, token)
      ).catch(() => null);
      if (answer?.status === "ok" || (await wasTaken(backend, scopeId, destination, token))) continue;
      ok = false;
      break;
    }
    (ok ? succeeded : failed).push(destination);
  }
  return { succeeded, failed };
}
