// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (EditSession, beginEdit, cancelEdit,
// editSubmissionEnabled, the Send tap while editing)
// Editing a sent message in the composer. The draft stays where it is, and is there again afterwards. What the text is, who
// it mentions and how it is saved are the core's (core/crates/domain/src/conversation/composer/text.rs).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { hasCode } from "../../../backend/call";
import { presentError, t } from "../../../i18n";
import { toasts } from "../../../ui";
import type { ComposerSource, Editing } from "../composer/Composer";
import { sizeNotice } from "../composer/sizeLimit";
import { createTextComposer, type TextComposerModel } from "../composer/textComposer";
import type { Composing } from "../composer/useComposer";

interface Session {
  /** Another one for each edit. */
  key: number;
  messageIdHex: string;
  text: TextComposerModel;
}

export interface EditComposer {
  key: number;
  composing: ComposerSource;
  editing: Editing;
}

const noSession = () => () => {};
const nothing = () => null;

export function useEditing(composing: Composing, scopeId: string, groupIdHex: string) {
  const backend = useBackend();
  const [session, setSession] = useState<Session | null>(null);
  const keys = useRef(0);
  const { candidates, availability, open } = composing;
  // Not what is typed: the composer follows that by itself, so that a keystroke does not redraw the conversation.
  const shown = useSyncExternalStore(session?.text.subscribe ?? noSession, session?.text.outline ?? nothing);

  // Nothing can be written any more. When the message is deleted meanwhile, the text stays, and saving does nothing.
  const inactive = availability === null || availability.inactive !== null;
  useEffect(() => {
    if (inactive) setSession(null);
  }, [inactive]);
  // The core's composer of the edit, while it is open.
  useEffect(() => session?.text.follow(), [session]);
  // A message that cannot be changed is not edited.
  const missing = shown?.missing === true;
  useEffect(() => {
    if (missing) setSession(null);
  }, [missing]);

  const begin = (row: TimelineMessageRecord) => {
    keys.current += 1;
    const purpose = { type: "edit", messageIdHex: row.messageIdHex } as const;
    setSession({ key: keys.current, messageIdHex: row.messageIdHex, text: createTextComposer({ backend, scopeId, groupIdHex, purpose }) });
  };
  const cancel = () => setSession(null);

  const save = (canSend: boolean): boolean => {
    if (!session || !canSend || shown?.sending) return false;
    if (session.text.overage() !== null) {
      toasts.error(sizeNotice(t));
      return false;
    }
    const { key, text } = session;
    void text.send(false).then(
      (saved) => {
        // Another one may have begun meanwhile.
        if (saved) setSession((current) => (current?.key === key ? null : current));
      },
      (error: unknown) =>
        toasts.error(hasCode(error, "MessageTooLong") ? sizeNotice(t) : presentError(t("composer.send-failed"), error)),
    );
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
        setText: session.text.setText,
        pickMention: session.text.pickMention,
        setReply: () => {},
        overage: session.text.overage,
        send: save,
        resolveConflict: async () => {},
      },
    },
    editing: {
      original: shown?.original ?? "",
      canSave: session.text.canSend,
      saving: shown?.sending === true,
      onCancel: cancel,
    },
  };
  return { composer, begin, cancel, editedId: session?.messageIdHex ?? null };
}
