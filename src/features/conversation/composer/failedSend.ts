// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (retry and discard of a
// message that was not sent, DurableConvergenceRetryPolicy)
import type { Backend, ConversationMessage } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { outgoingIdOf, type OutgoingStore } from "../attach/outgoing";
import { isScopeClosed } from "./model";

interface Place {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  /** The messages on their way (#1080). */
  outgoing: OutgoingStore;
  /** MDK's rows as they are now. */
  messages: () => readonly ConversationMessage[];
  /** Whether MDK allows sending now. */
  canSend: () => boolean;
}

/**
 * Tries once more to deliver a message. The core makes the attempts and shows the row as sending meanwhile
 * (conversation/messages/retry.rs). White Noise first pumps the account workers (`durableRetryOperations.catchUp`), as a
 * retry usually follows a network change; the back end has no command for that yet (#933), so it is left out here
 * (docs/ui-decisions.md).
 */
export async function retrySend(place: Place, messageIdHex: string): Promise<void> {
  const { backend, scopeId, groupIdHex } = place;
  const outgoing = outgoingIdOf(messageIdHex);
  if (outgoing !== null) return retryOutgoing(place, outgoing);
  if (!navigator.onLine) {
    toasts.warning({ title: t("composer.retry-offline") });
    return;
  }
  try {
    const answer = await unwrap(backend.commands.retryFailedSend(scopeId, groupIdHex, messageIdHex));
    if (answer.outcome !== "failed") return;
    toasts.error(answer.error ? presentError(t("composer.send-failed"), answer.error) : { title: t("composer.send-failed") });
  } catch (error) {
    if (!isScopeClosed(error)) toasts.error(presentError(t("composer.send-failed"), error));
  }
}

/** Sends a message the core had on its way that failed again: a text, or media from the copies kept of it (#1080). */
async function retryOutgoing({ outgoing, canSend }: Place, id: string) {
  if (!navigator.onLine) {
    toasts.warning({ title: t("composer.retry-offline") });
    return;
  }
  if (!canSend()) {
    toasts.error({ title: t("composer.send-failed") });
    return;
  }
  try {
    await outgoing.retry(id);
  } catch (error) {
    toasts.error(presentError(t("composer.send-failed"), error));
  }
}

function shownStatus({ messages }: Place, messageIdHex: string) {
  const row = messages().find(({ timeline }) => timeline.messageIdHex === messageIdHex);
  return row?.timeline.delivery;
}

/**
 * Removes a message that was not sent, here only: nobody received it. When it is no failed send any more (it may have been
 * delivered since), the user's Delete stays what it was before: a delete for the user only (`deleteForMe`).
 */
export async function discardSend(
  place: Place,
  messageIdHex: string,
  deleteForMe: (messageIdHex: string) => void,
) {
  const { backend, scopeId, groupIdHex, outgoing } = place;
  const media = outgoingIdOf(messageIdHex);
  if (media !== null) {
    try {
      await outgoing.discard(media);
    } catch (error) {
      toasts.error(presentError(t("composer.discard-failed"), error));
    }
    return;
  }
  // It is being tried again.
  if (shownStatus(place, messageIdHex) === "sending") {
    toasts.warning({ title: t("composer.still-sending") });
    return;
  }
  try {
    const { outcome } = await unwrap(backend.commands.discardFailedSend(scopeId, groupIdHex, messageIdHex));
    if (outcome === "stillSending") toasts.warning({ title: t("composer.still-sending") });
    if (outcome === "notFailedSend") deleteForMe(messageIdHex);
  } catch (error) {
    toasts.error(presentError(t("composer.discard-failed"), error));
  }
}
