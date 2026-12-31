// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/threads.odin (thread_can_send, thread_send_paused) and the send of a thread
// message in whitenoise-linux/app/timeline_worker.odin, over MDK v0.19.0's send_thread_message
// What is written in an open thread, and its send, which the core keeps (core/crates/domain/src/conversation/composer/text.rs).
// The thread's composer has no draft in MDK: MDK's draft has no thread.
import type { Backend } from "../../../backend/backend";
import { hasCode } from "../../../backend/call";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import type { ComposerOutline } from "../composer/model";
import { sizeNotice } from "../composer/sizeLimit";
import { createTextComposer } from "../composer/textComposer";
import { isUnavailableParent, type Placement, placementText } from "./rules";

export interface ThreadComposerOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  /** The message the next send answers: the root of the open thread. */
  parent: () => string | null;
  placement: () => Placement;
  /** After MDK took a message. */
  onSent?: () => void;
}

/** The composer's outline of a thread: no reply, no draft to wait for, nothing on its way that it shows. */
export const threadOutline: ComposerOutline = {
  replyTo: null,
  draft: "ready",
  conflicted: false,
  attachments: [],
  members: [],
  staging: [],
  rejections: [],
  room: 1,
};

export function createThreadComposer({ backend, scopeId, groupIdHex, parent, placement, onSent }: ThreadComposerOptions) {
  const text = createTextComposer({ backend, scopeId, groupIdHex, purpose: { type: "thread" } });

  function refused(error: unknown) {
    if (hasCode(error, "MessageTooLong")) toasts.error(sizeNotice(t));
    else if (isUnavailableParent(error)) toasts.warning({ title: t("threads.unavailable") });
    else toasts.error(presentError(t("threads.send-failed"), error));
  }

  return {
    state: text.state,
    subscribe: text.subscribe,
    /** Keeps the core's composer for the conversation until the returned function is called. */
    follow: text.follow,
    setText: text.setText,
    pickMention: text.pickMention,
    /** A reply cannot be written in a thread. */
    setReply() {},
    overage: text.overage,
    resolveConflict: async () => {},
    /** Whether the composer is empty: Escape then leaves the thread. */
    isEmpty: text.isEmpty,
    /**
     * Sends what is written, and the composer is empty when it returns true. Not while the root is being checked or is
     * gone: that is said, and what was written stays. A refused text comes back unless something was written since.
     */
    send(canSend: boolean): boolean {
      const paused = placementText(placement());
      if (paused) {
        toasts.warning({ title: t(paused) });
        return false;
      }
      const root = parent();
      if (!canSend || root === null || text.isEmpty() || text.state().sending) return false;
      if (text.overage() !== null) {
        toasts.error(sizeNotice(t));
        return false;
      }
      text.answer(root);
      void text.send(true).then((sent) => {
        if (sent) onSent?.();
      }, refused);
      return true;
    },
  };
}

export type ThreadComposerModel = ReturnType<typeof createThreadComposer>;
