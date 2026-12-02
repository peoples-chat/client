// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (inviteResponseArea, the
// centred prompt of timeline, acceptInvite, prepareInviteDecline), drawn as m-request
// A chat the account is invited to, for its conversation: who invites in place of the messages when there are none, and the
// answer in place of the composer. The messages there are stay the conversation's own, so they are still there once the
// invitation is accepted.
import type { ReactNode } from "react";
import { useApp, useSession } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, Icon } from "../../../ui";
import { departureOf, isDirect, titleOf } from "../../chats/preview";
import type { ChatScope } from "../../chats/useChats";
import type { OpenConversation } from "../../conversation/timeline/useConversationWindow";
import { AdvisoryPrompt } from "../details/AdvisoryPrompt";
import "./invitation.css";
import { hasMessage, inviterName } from "./rules";
import { useInvitation, useInviter } from "./useInvitation";

export interface InvitationParts {
  /** The chat waits for the account's answer. */
  pending: boolean;
  /** In place of the timeline, while there is nothing to read. Null where the timeline is shown. */
  prompt: ReactNode;
  /** In place of the composer, with the question before an admin declines. Null for a chat that is no invitation. */
  answer: ReactNode;
}

export function useInvitationParts({
  scope: { scopeId },
  chat,
  open,
  onAccepted,
}: {
  scope: ChatScope;
  chat: PresentedChatRow;
  open: OpenConversation;
  /** The buttons go away, and the focus would with them. */
  onAccepted: () => void;
}): InvitationParts {
  const t = useT();
  const { navigation } = useApp();
  const { activeAccountRef } = useSession();
  const { groupIdHex } = chat.row;
  const { window, error } = open.state;
  const pending = departureOf(chat) === "pendingInvite";
  const inviter = useInviter(scopeId, groupIdHex, pending);
  const invitation = useInvitation({
    scopeId,
    groupIdHex,
    capabilities: window?.header.capabilities ?? null,
    onAccepted,
    onDeclined: () => navigation.closeChat(groupIdHex, activeAccountRef),
  });
  if (!pending) return { pending, prompt: null, answer: null };
  const { inFlight, accepted } = invitation;

  // A direct chat has only one other person.
  const name = inviter.name ?? (isDirect(chat) && chat.presentation.titleSource !== "peerFallback" ? titleOf(chat, t) : null);
  const sentence = inviter.loading ? "" : t("chats.invited-by", { name: inviterName(name) ?? t("chats.someone") });
  const onlyInvitation = window !== null && !error && !hasMessage(window.messages);

  return {
    pending,
    prompt: onlyInvitation ? (
      // The answer below says the same.
      <p className="invitation-prompt" aria-hidden="true" data-testid="invitation-prompt">
        {sentence}
      </p>
    ) : null,
    answer: (
      <>
        {!accepted && (
          <footer className="invitation-answer" data-testid="invitation">
            <p role="status" data-testid="invitation-text">
              {sentence !== "" && (
                <>
                  <Icon name="message" size={18} />
                  <span>{sentence}</span>
                </>
              )}
            </p>
            <div className="invitation-buttons">
              <Button
                emphasis="secondary"
                loading={inFlight === "declining"}
                disabled={inFlight === "accepting"}
                data-testid="decline-invitation"
                onClick={invitation.decline}
              >
                {t("newGroup.decline")}
              </Button>
              <Button
                loading={inFlight === "accepting"}
                disabled={inFlight === "declining"}
                data-testid="accept-invitation"
                onClick={invitation.accept}
              >
                {t("newGroup.accept")}
              </Button>
            </div>
          </footer>
        )}
        {invitation.asksToStepDown && (
          <ConfirmDialog
            title={t("newGroup.decline-title")}
            message={t("newGroup.step-down")}
            action={{ label: t("newGroup.step-down-action"), destructive: true }}
            onConfirm={invitation.stepDownAndDecline}
            onClose={invitation.cancelStepDown}
            data-testid="step-down"
          />
        )}
        <AdvisoryPrompt prompter={invitation.prompter} />
      </>
    ),
  };
}
