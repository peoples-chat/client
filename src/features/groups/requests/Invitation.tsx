// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (inviteResponseArea, the
// centred prompt of timeline, acceptInvite, prepareInviteDecline), drawn as m-request
// A chat the account is invited to: what is in it, to read only, and the answer in place of the composer.
import { useApp, useSession } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, Icon } from "../../../ui";
import { isDirect, titleOf } from "../../chats/preview";
import type { ChatScope } from "../../chats/useChats";
import { useMessageActions } from "../../conversation/messages/actions";
import { Message } from "../../conversation/messages/Message";
import { loadedIn } from "../../conversation/messages/rules";
import { Timeline } from "../../conversation/timeline/Timeline";
import { useConversationWindow } from "../../conversation/timeline/useConversationWindow";
import "./invitation.css";
import { hasMessage, inviterName } from "./rules";
import { useInvitation, useInviter } from "./useInvitation";

export function Invitation({
  scope: { scopeId, accountIdHex },
  chat,
  onAccepted,
}: {
  scope: ChatScope;
  chat: PresentedChatRow;
  /** The buttons go away, and the focus would with them. */
  onAccepted: () => void;
}) {
  const t = useT();
  const { navigation } = useApp();
  const { activeAccountRef } = useSession();
  const { groupIdHex } = chat.row;
  const open = useConversationWindow({ scopeId, groupIdHex });
  const actions = useMessageActions();
  const { window, error } = open.state;
  const inviter = useInviter(scopeId, groupIdHex);
  const invitation = useInvitation({
    scopeId,
    groupIdHex,
    capabilities: window?.header.capabilities ?? null,
    onAccepted,
    onDeclined: () => navigation.closeChat(groupIdHex, activeAccountRef),
  });
  const { inFlight, accepted } = invitation;

  // A direct chat has only one other person.
  const name = inviter.name ?? (isDirect(chat) && chat.presentation.titleSource !== "peerFallback" ? titleOf(chat, t) : null);
  const sentence = inviter.loading ? "" : t("chats.invited-by", { name: inviterName(name) ?? t("chats.someone") });
  const onlyInvitation = window !== null && !error && !hasMessage(window.messages);

  return (
    <div className="invitation" data-testid="invitation">
      {onlyInvitation ? (
        // The answer below says the same.
        <p className="invitation-prompt" aria-hidden="true" data-testid="invitation-prompt">
          {sentence}
        </p>
      ) : (
        <Timeline
          open={open}
          renderMessage={(row) => (
            <Message
              {...row}
              ownAccountIdHex={accountIdHex}
              group={!isDirect(chat)}
              actions={actions}
              loaded={loadedIn(window?.messages)}
            />
          )}
        />
      )}
      {!accepted && (
        <footer className="invitation-answer">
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
    </div>
  );
}
