// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/threads.odin (thread_can_send, thread_send_paused) and the send of a thread
// message in whitenoise-linux/app/timeline_worker.odin, over MDK v0.19.0's send_thread_message
// What is written in an open thread, and its send. The thread's composer has no draft in MDK: MDK's draft has no thread.
import type { Backend } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import { canonical, type MentionCandidate, type MentionSelection, picked, reconciled, trimmed } from "../composer/mentions";
import type { ComposerOutline } from "../composer/model";
import { admitsText, sizeNotice, textOverage } from "../composer/sizeLimit";
import { isUnavailableParent, type Placement, placementText } from "./rules";

export interface ThreadComposerState {
  text: string;
  mentions: readonly MentionSelection[];
}

export interface ThreadComposerOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  /** The message the next send answers: the root of the open thread. */
  parent: () => string | null;
  placement: () => Placement;
  members: () => readonly MentionCandidate[] | null;
  /** After MDK took a message. */
  onSent?: () => void;
}

/** The composer's outline of a thread: no reply, no draft to wait for, nothing on its way that it shows. */
export const threadOutline: ComposerOutline = {
  replyTo: null,
  draft: "ready",
  conflicted: false,
  pending: [],
  deliveries: new Map(),
  attachments: [],
};

export function createThreadComposer({ backend, scopeId, groupIdHex, parent, placement, members, onSent }: ThreadComposerOptions) {
  let state: ThreadComposerState = { text: "", mentions: [] };
  const listeners = new Set<() => void>();
  const set = (next: ThreadComposerState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const outgoing = () => canonical(trimmed({ text: state.text, mentions: [...state.mentions] }), members());

  async function submit(root: string, text: string, typed: ThreadComposerState) {
    try {
      await unwrap(backend.commands.sendThreadMessage(scopeId, groupIdHex, root, text, []));
      onSent?.();
    } catch (error) {
      // What was written comes back, unless something else was written meanwhile.
      if (state.text === "") set(typed);
      if (isUnavailableParent(error)) toasts.warning({ title: t("threads.unavailable") });
      else toasts.error(presentError(t("threads.send-failed"), error));
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setText(text: string) {
      if (text !== state.text) set({ text, mentions: reconciled(state.mentions, state.text, text) });
    },
    pickMention(candidate: MentionCandidate) {
      set(picked({ text: state.text, mentions: [...state.mentions] }, candidate));
    },
    /** A reply cannot be written in a thread. */
    setReply() {},
    overage: () => textOverage(outgoing()),
    resolveConflict: async () => {},
    /** Whether the composer is empty: Escape then leaves the thread. */
    isEmpty: () => state.text.trim() === "",
    /**
     * Sends what is written, and the composer is empty when it returns true. Not while the root is being checked or is
     * gone: that is said, and what was written stays.
     */
    send(canSend: boolean): boolean {
      const paused = placementText(placement());
      if (paused) {
        toasts.warning({ title: t(paused) });
        return false;
      }
      const root = parent();
      if (!canSend || root === null) return false;
      const text = outgoing();
      if (text === "") return false;
      if (!admitsText(text)) {
        toasts.error(sizeNotice(t, true));
        return false;
      }
      const typed = state;
      set({ text: "", mentions: [] });
      void submit(root, text, typed);
      return true;
    },
  };
}

export type ThreadComposerModel = ReturnType<typeof createThreadComposer>;
