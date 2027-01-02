// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Forwarding/MessageForwardViewModel.swift (prepare, send,
// MessageForwardUnavailableFiles) and whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift
// (forwardDestinations, forwardMessages)
// Where a forward can go, preparing it, and sending it: the core does each (core/crates/domain/src/api/forward.rs).
import type { Backend, ForwardResult, PresentedChatRow, TimelineMessageRecord } from "../../../backend/backend";
import { untilAborted } from "../../../backend/attachments";
import { unwrap } from "../../../backend/call";
import type { Translate } from "../../../i18n";
import { singleLine } from "../../chats/text";
import { type ForwardPlan, forwardSource } from "./rules";

/** The chats a forward can go to, in the order of the list. */
export const loadDestinations = (backend: Backend, scopeId: string): Promise<PresentedChatRow[]> =>
  unwrap(backend.commands.forwardDestinations(scopeId));

/** Of one attachment. */
const nameOf = (fileName: string | null, t: Translate) => singleLine(fileName ?? "", 255) ?? t("forward.attachment");

/**
 * Has the core get every attachment of the messages before anything is sent, downloading what is not kept here. Stops
 * waiting when `signal` aborts.
 */
export async function makePlan(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  rows: readonly TimelineMessageRecord[],
  t: Translate,
  signal?: AbortSignal,
): Promise<ForwardPlan> {
  const prepared = backend.commands.prepareForward(scopeId, groupIdHex, rows.map(forwardSource));
  const { forwardId, unavailable, sendable } = await untilAborted(unwrap(prepared), signal);
  return { forwardId, unavailable: unavailable.map((name) => nameOf(name, t)), sendable };
}

/** Sends the plan to each chat. Sent again, what already went into a chat is not sent twice. Refused whole: none has it. */
export async function sendPlan(
  backend: Backend,
  scopeId: string,
  plan: ForwardPlan,
  destinations: readonly string[],
): Promise<ForwardResult> {
  try {
    return await unwrap(backend.commands.sendForward(scopeId, plan.forwardId, [...destinations]));
  } catch {
    return { succeeded: [], failed: [...destinations] };
  }
}
