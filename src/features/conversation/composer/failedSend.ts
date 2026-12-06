// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (retry and discard of a
// message that was not sent, DurableConvergenceRetryPolicy)
import type { Backend, ConversationMessage } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { outgoingIdOf, type OutgoingStore } from "../attach/outgoing";
import { type ComposerModel, isScopeClosed } from "./model";
import { pendingIdOf } from "./optimistic";
import { sendStatus } from "./sendStatus";

export const deliveryAttempts = 6;
export const deliveryDelay = 2500;
const tailLength = 50;

interface Place {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  model: ComposerModel;
  /** The media messages on their way (#1080). */
  outgoing: OutgoingStore;
  /** MDK's rows as they are now. */
  messages: () => readonly ConversationMessage[];
  /** Whether MDK allows sending now. */
  canSend: () => boolean;
}

/**
 * Tries once more to deliver a message. MDK keeps one it has: its text is not sent again. White Noise first pumps the account
 * workers (`durableRetryOperations.catchUp`), as a retry usually follows a network change; the back end has no command for that
 * yet (#933), so it is left out here (docs/ui-decisions.md).
 */
export async function retrySend(place: Place, messageIdHex: string): Promise<void> {
  const { model, canSend } = place;
  const pending = pendingIdOf(messageIdHex);
  if (pending !== null) return model.retry(pending, canSend);
  const outgoing = outgoingIdOf(messageIdHex);
  if (outgoing !== null) return retryOutgoing(place, outgoing);
  if (!navigator.onLine) {
    toasts.warning({ title: t("composer.retry-offline") });
    return;
  }
  // A press while it is tried, or on one that was delivered meanwhile.
  const shown = shownStatus(place, messageIdHex);
  if (model.state().deliveries.has(messageIdHex) || (shown !== "failed" && shown !== "sending")) return;
  // It can take seconds until the relays are there again.
  model.setDelivery(messageIdHex, "sending");
  let delivered = false;
  try {
    delivered = await deliver(place, messageIdHex);
  } finally {
    // MDK's row may be outside of the window, or not have come yet.
    model.setDelivery(messageIdHex, delivered && shownStatus(place, messageIdHex) !== "sent" ? "sent" : null);
  }
}

/** Sends a media message that failed again, from the copies its attachments were kept in (#1080). */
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
  return row && sendStatus(row.timeline);
}

/** The status MDK has for it now, which the window may not show yet. Undefined for a row that is in neither. */
async function currentStatus(place: Place, messageIdHex: string) {
  const { backend, scopeId, groupIdHex } = place;
  try {
    const page = await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: tailLength }));
    const row = page.messages.find((message) => message.messageIdHex === messageIdHex);
    if (row) return sendStatus(row);
  } catch {
    // The window still says something.
  }
  return shownStatus(place, messageIdHex);
}

/** Whether it was delivered. When not, that is said. */
async function deliver(place: Place, messageIdHex: string): Promise<boolean> {
  const { backend, scopeId, groupIdHex } = place;
  let failure: { error: unknown } | null = null;
  for (let attempt = 0; attempt < deliveryAttempts; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, deliveryDelay));
    if (shownStatus(place, messageIdHex) === "sent") return true;
    try {
      const { published } = await unwrap(backend.commands.retryGroupConvergence(scopeId, groupIdHex));
      // Relays have it, whatever the window shows.
      if (published > 0) return true;
      failure = null;
    } catch (error) {
      if (isScopeClosed(error)) return false;
      failure = { error };
      // Another member has to let this device in again: trying cannot help.
      if (hasCode(error, "GroupUnrecoverableRepairRequired")) break;
      // It may have been done all the same.
      if (hasCode(error, "AccountWorkerResponseTimedOut") && (await currentStatus(place, messageIdHex)) === "sent") return true;
    }
  }
  const status = await currentStatus(place, messageIdHex);
  if (status === "sent") return true;
  // It is gone: nothing is left that failed.
  if (status === undefined) return false;
  if (failure) toasts.error(presentError(t("composer.send-failed"), failure.error));
  else toasts.error({ title: t("composer.send-failed") });
  return false;
}

/**
 * Removes a message that was not sent, here only: nobody received it. When it is no failed send any more (it may have been
 * delivered since), the user's Delete stays what it was before: a delete for the user only (`deleteForMe`).
 */
export async function discardSend(
  { backend, scopeId, groupIdHex, model, outgoing }: Place,
  messageIdHex: string,
  deleteForMe: (messageIdHex: string) => void,
) {
  const pending = pendingIdOf(messageIdHex);
  if (pending !== null) return model.discard(pending);
  const media = outgoingIdOf(messageIdHex);
  if (media !== null) {
    try {
      await outgoing.discard(media);
    } catch (error) {
      toasts.error(presentError(t("composer.discard-failed"), error));
    }
    return;
  }
  if (model.state().deliveries.get(messageIdHex) === "sending") {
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
