// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerShareSheets.swift (the Contact option opens
// the picker; what is picked is sent at once, without a preview) and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/
// android/ui/conversation/share/UserShare.kt (a person goes out as `nostr:<npub>` and comes in as a card that opens them)
// Sharing a person in an open conversation, for its screen: the attach option, the picker, and the card in the bubbles.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useApp } from "../../../app/context";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { presentError, useT } from "../../../i18n";
import { Sheet, toasts } from "../../../ui";
import { ConversationChooser, PromptCard } from "../../people/NewChat";
import { useDirectChat } from "../../people/useDirectChat";
import type { Person } from "../../people/usePeople";
import type { Composing } from "../composer/useComposer";
import { isScopeClosed, newToken } from "../composer/model";
import { ContactCard } from "./ContactCard";
import { ContactPicker } from "./ContactPicker";
import { contactShareText, sharedContact } from "./rules";

export interface ContactShareOptions {
  composing: Composing;
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** A sent message is being edited: nothing else is written then. */
  editing?: boolean;
  /** After a contact was sent, as for `timeline.showLatest()`. */
  onSent?: () => void;
}

export interface ContactShare {
  /** Whether a contact can be sent here now. */
  canShare: boolean;
  /** The attach option: the picker. */
  open: () => void;
  /** For the bubbles' `text`: the card in place of a message that is a contact. Nothing for any other. */
  part: (row: TimelineMessageRecord) => ReactNode;
  /** The picker, and what Message on a card leads to. */
  layer: ReactNode;
}

export function useContactShare({
  composing,
  scopeId,
  accountIdHex,
  groupIdHex,
  editing = false,
  onSent,
}: ContactShareOptions): ContactShare {
  const t = useT();
  const { commands } = useBackend();
  const { navigation, presentChat } = useApp();
  const canSend = composing.availability?.canSend === true;
  const canShare = canSend && !editing;
  const [picking, setPicking] = useState(false);
  const live = useRef({ canShare, onSent });
  useLayoutEffect(() => {
    live.current = { canShare, onSent };
  });
  // Where nothing can be written any more, nobody can be shared.
  useEffect(() => {
    if (!canShare) setPicking(false);
  }, [canShare]);

  const chat = useDirectChat(scopeId, (other) => presentChat({ groupIdHex: other }));

  /** Each person as a message of their own, in the order they were chosen (picked.forEach { sendSharedUser(it) }). */
  const send = async (people: readonly Person[]) => {
    setPicking(false);
    for (const person of people) {
      if (!live.current.canShare) return;
      try {
        await unwrap(commands.sendTextWithClientToken(scopeId, groupIdHex, contactShareText(person.npub), [], newToken()));
        live.current.onSent?.();
      } catch (error) {
        if (isScopeClosed(error)) return;
        toasts.error(presentError(t("attach.contact-send-failed"), error));
      }
    }
  };

  return {
    canShare,
    open: () => {
      if (canShare) setPicking(true);
    },
    part: (row) => {
      const npub = sharedContact(row.plaintext);
      if (npub === null) return null;
      return (
        <ContactCard
          npub={npub}
          scopeId={scopeId}
          ownAccountIdHex={accountIdHex}
          starting={chat.busyWith}
          onOpen={navigation.presentProfile}
          onMessage={chat.choose}
        />
      );
    },
    layer: (
      <>
        {picking && (
          <ContactPicker
            scopeId={scopeId}
            accountIdHex={accountIdHex}
            onSend={(people) => void send(people)}
            onClose={() => setPicking(false)}
          />
        )}
        {chat.prompt && (
          <Sheet title={t("profile.message")} onClose={chat.dismissPrompt} data-testid="contact-start-prompt">
            <PromptCard prompt={chat.prompt} chat={chat} />
          </Sheet>
        )}
        {chat.chooser && <ConversationChooser chooser={chat.chooser} chat={chat} />}
      </>
    ),
  };
}
