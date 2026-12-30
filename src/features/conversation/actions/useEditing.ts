// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (EditSession, beginEdit, cancelEdit,
// editSubmissionEnabled, the Send tap while editing)
// Editing a sent message in the composer. The draft stays where it is, and is there again afterwards.
import { useEffect, useRef, useState } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { t } from "../../../i18n";
import { toasts } from "../../../ui";
import type { ComposerSource, Editing } from "../composer/Composer";
import { canonical, displayed, type MentionText, picked, reconciled, trimmed } from "../composer/mentions";
import { plainMessageBody } from "../messages/plainBody";
import { admitsText, sizeNotice, textOverage } from "../composer/sizeLimit";
import type { Composing } from "../composer/useComposer";
import type { ActionModel } from "./model";
import { editedText } from "./rules";

interface Session {
  /** Another one for each edit. */
  key: number;
  messageIdHex: string;
  /** As it is stored. */
  original: string;
  /** As it is shown. */
  shown: string;
  /** What is typed: the composer follows it by itself, so that a keystroke does not redraw the conversation. */
  text: EditText;
  saving: boolean;
}

type EditText = ReturnType<typeof editText>;

function editText(initial: MentionText) {
  let value = initial;
  /** While it is saved nothing changes it. */
  let frozen = false;
  const listeners = new Set<() => void>();
  return {
    state: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change(update: (text: MentionText) => MentionText) {
      if (frozen) return;
      value = update(value);
      for (const listener of [...listeners]) listener();
    },
    freeze(on: boolean) {
      frozen = on;
    },
  };
}

export interface EditComposer {
  key: number;
  composing: ComposerSource;
  editing: Editing;
}

export function useEditing(composing: Composing, model: ActionModel) {
  const [session, setSession] = useState<Session | null>(null);
  const keys = useRef(0);
  const { candidates, availability, open } = composing;
  // Nobody is known to be a member until the roster is read.
  const members = candidates.length > 0 ? candidates : null;
  const nameOf = (npub: string) => candidates.find((member) => member.npub === npub)?.displayName;

  // Nothing can be written any more. When the message is deleted meanwhile, the text stays, and saving does nothing.
  const inactive = availability === null || availability.inactive !== null;
  useEffect(() => {
    if (inactive) setSession(null);
  }, [inactive]);

  const begin = (row: TimelineMessageRecord) => {
    const text = displayed(row.plaintext, nameOf);
    keys.current += 1;
    setSession({
      key: keys.current,
      messageIdHex: row.messageIdHex,
      original: row.plaintext,
      shown: text.text,
      text: editText(text),
      saving: false,
    });
  };
  const cancel = () => setSession(null);

  // Read when they are needed: the text is not this hook's state.
  const outgoingOf = (current: Session) => canonical(trimmed(current.text.state()), members);
  const canSaveOf = (current: Session, outgoing = outgoingOf(current)) =>
    outgoing.trim() !== "" && outgoing !== current.original;

  const save = (canSend: boolean): boolean => {
    if (!session || session.saving || !canSend) return false;
    const outgoing = outgoingOf(session);
    if (!admitsText(outgoing)) {
      toasts.error(sizeNotice(t, true));
      return false;
    }
    if (!canSaveOf(session, outgoing) || editedText(outgoing) === null) return false;
    const { key, messageIdHex, text } = session;
    text.freeze(true);
    setSession({ ...session, saving: true });
    void model.edit(messageIdHex, outgoing, plainMessageBody(trimmed(text.state()).text)).then((saved) => {
      if (!saved) text.freeze(false);
      // Another one may have begun meanwhile.
      setSession((current) => (current?.key !== key ? current : saved ? null : { ...current, saving: false }));
    });
    // The text stays until it is saved.
    return false;
  };

  const composer: EditComposer | null = session && {
    key: session.key,
    composing: {
      availability,
      candidates,
      open,
      state: { ...composing.state, replyTo: null, draft: "ready", conflicted: false },
      model: {
        state: session.text.state,
        subscribe: session.text.subscribe,
        setText: (text) =>
          session.text.change((before) => ({ text, mentions: reconciled(before.mentions, before.text, text) })),
        pickMention: (person) => session.text.change((before) => picked(before, person)),
        setReply: () => {},
        overage: () => textOverage(outgoingOf(session)),
        send: save,
        resolveConflict: async () => {},
      },
    },
    editing: { original: session.shown, canSave: () => canSaveOf(session), saving: session.saving, onCancel: cancel },
  };
  return { composer, begin, cancel, editedId: session?.messageIdHex ?? null };
}
