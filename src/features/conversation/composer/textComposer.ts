// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (EditSession, the Send tap
// while editing) and whitenoise-linux/app/threads.odin (the send of a thread message)
// What the screen shows of a composer of an answer in a thread or of an edit, which the core keeps
// (core/crates/domain/src/conversation/composer/text.rs): who is mentioned, what is sent, and whether it can be. The field's
// text is the page's, for each keystroke; every change goes to the core with a sequence, and what the core says back is shown
// once it has all of them.
import type { Backend, ComposerEdit, TextComposerPurpose, TextComposerState } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { followSubscription } from "../../../backend/subscription";
import type { MentionCandidate } from "./mentions";
import { nextSequence } from "./model";

export interface TextComposerShown {
  text: string;
  /** An edit's message as it was; null for an answer, and until the core read it. */
  original: string | null;
  /** The message of an edit is not there to change. */
  missing: boolean;
  sending: boolean;
}

/**
 * The state without what is typed. The screen around the composer follows only this, so that a keystroke redraws the composer
 * and not the timeline.
 */
export type TextComposerOutline = Omit<TextComposerShown, "text">;

export interface TextComposerOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  purpose: TextComposerPurpose;
}

export function createTextComposer({ backend, scopeId, groupIdHex, purpose }: TextComposerOptions) {
  const { commands } = backend;
  let state: TextComposerShown = { text: "", original: null, missing: false, sending: false };
  let outline: TextComposerOutline = { original: null, missing: false, sending: false };
  let core: TextComposerState | null = null;
  let subId: string | null = null;
  /** The page's last change; the core's state is shown once it has it. */
  let told = 0;
  /** The commands to the core, one after the other: a change before a Send is had at the Send. */
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  function set(change: Partial<TextComposerShown>) {
    state = { ...state, ...change };
    const { original, missing, sending } = state;
    if (original !== outline.original || missing !== outline.missing || sending !== outline.sending) {
      outline = { original, missing, sending };
    }
    for (const listener of [...listeners]) listener();
  }

  function queued<T>(work: (id: string) => Promise<T>): Promise<T | null> {
    const done = queue.then(
      () => (subId === null ? null : work(subId)),
      () => (subId === null ? null : work(subId)),
    );
    queue = done.catch(() => undefined);
    return done;
  }

  function tell(edit: ComposerEdit) {
    const sequence = nextSequence();
    told = sequence;
    void queued((id) => commands.editTextComposer(id, String(sequence), edit));
  }

  function heard(next: TextComposerState) {
    core = next;
    const current = Number(next.sequence) >= told;
    set({
      ...(current ? { text: next.text } : {}),
      original: next.original,
      missing: next.missing,
      sending: next.sending,
    });
  }

  return {
    state: () => state,
    /** The same object until something but the text changes. */
    outline: () => outline,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Shows the core's composer until the returned function is called, which ends it. */
    follow(): () => void {
      return followSubscription<TextComposerState>(
        backend,
        (channel) => commands.openTextComposer(scopeId, groupIdHex, purpose, channel),
        {
          onSnapshot(snapshot, id) {
            subId = id;
            heard(snapshot);
          },
          onUpdate: heard,
        },
      );
    },
    setText(text: string) {
      if (text === state.text) return;
      set({ text });
      tell({ type: "text", text });
    },
    /** The member picked for what is typed after the "@" at the end; the core puts their name in the text. */
    pickMention(candidate: MentionCandidate) {
      tell({ type: "mention", accountIdHex: candidate.accountIdHex });
    },
    /** The message an answer goes to: the root of the open thread. */
    answer(messageIdHex: string | null) {
      tell({ type: "reply", messageIdHex });
    },
    /** By how much the text is too long as it would be sent, as the core counted it last. */
    overage: () => core?.overage ?? null,
    /** Whether a Send would send, as the core said it last of the page's last change. */
    canSend: () => core !== null && Number(core.sequence) >= told && core.canSend && !core.sending,
    isEmpty: () => state.text.trim() === "",
    /**
     * Sends what is written. `empties`: an answer leaves the composer empty at once, an edit keeps its text until it is
     * saved. Answers whether it was sent; a refusal is thrown.
     */
    send(empties: boolean): Promise<boolean | null> {
      const sequence = nextSequence();
      told = sequence;
      if (empties) set({ text: "" });
      return queued((id) => unwrap(commands.sendTextComposer(id, String(sequence))));
    },
  };
}

export type TextComposerModel = ReturnType<typeof createTextComposer>;
