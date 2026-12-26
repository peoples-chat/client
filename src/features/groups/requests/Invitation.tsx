// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (inviteResponseArea, the
// centred prompt of timeline, acceptInvite, prepareInviteDecline), drawn as m-request and the request boards 5.2.10 to
// 5.2.13 and 5.3.17: Block, which White Noise does not offer on an invitation, and the design's words
// A chat the account is invited to, for its conversation: who invites in place of the messages when there are none, the line
// "Not in your contacts" under a person's name, and the answer in place of the composer. The messages there are stay the
// conversation's own, so they are still there once the invitation is accepted. Opening it sends nothing: MDK never marks a
// chat read when it is opened, and a read position goes only to the account's own devices.
import { type ReactNode, useState } from "react";
import { useApp, useSession } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog } from "../../../ui";
import { ChatAvatar } from "../../chats/ChatAvatar";
import { departureOf, isDirect, titleOf } from "../../chats/preview";
import type { ChatScope } from "../../chats/useChats";
import { memberSubtitle } from "../../conversation/header";
import type { OpenConversation } from "../../conversation/timeline/useConversationWindow";
import { BlockDialog } from "../../safety/Block";
import { useBlockList, useTeamReporting } from "../../safety/blockList";
import { AdvisoryPrompt } from "../details/AdvisoryPrompt";
import "./invitation.css";
import { blockTarget, declinePlan, hasMessage, inviterName, showsNotInContacts } from "./rules";
import { useFollowing, useInvitation, useInviter } from "./useInvitation";

export interface InvitationParts {
  /** The chat waits for the account's answer. */
  pending: boolean;
  /** Under the title: "Not in your contacts". Null where the header says what it always does. */
  subtitle: string | null;
  /** Who or what it is about, large, above the messages there are. */
  intro: ReactNode;
  /** In place of the timeline, while there is nothing to read. Null where the timeline is shown. */
  prompt: ReactNode;
  /** In place of the composer, with the questions before blocking and before an admin declines. Null for a chat that is no invitation. */
  answer: ReactNode;
}

export function useInvitationParts({
  scope: { scopeId, accountIdHex },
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
  const direct = isDirect(chat);
  const { peerId } = chat.presentation;
  const inviter = useInviter(scopeId, groupIdHex, pending);
  const following = useFollowing(scopeId, pending && direct ? peerId : null);
  const { list: blockList } = useBlockList(scopeId);
  const team = useTeamReporting();
  const [askingToBlock, setAskingToBlock] = useState(false);
  const close = () => navigation.closeChat(groupIdHex, activeAccountRef);
  const invitation = useInvitation({
    scopeId,
    groupIdHex,
    capabilities: window?.header.capabilities ?? null,
    onAccepted,
    onDeclined: close,
  });
  if (!pending) return { pending, subtitle: null, intro: null, prompt: null, answer: null };
  const { inFlight, accepted } = invitation;

  // A chat of two is the other person's; a group's invitation is from who MDK recorded.
  const title = titleOf(chat, t);
  const named = direct && chat.presentation.titleSource !== "peerFallback" ? title : inviter.name;
  const name = inviterName(named) ?? t("chats.someone");
  const count = window?.header.memberCount ?? 0;
  const members = count > 0 ? memberSubtitle(count, false, t) : null;
  const known = direct || !inviter.loading;
  const sentence = !known
    ? ""
    : direct
      ? t("newGroup.request-person", { name })
      : members === null
        ? t("newGroup.request-group-prompt", { name, group: title })
        : t("newGroup.request-group", { name, group: title, members });
  const prompt = direct
    ? t("newGroup.request-person-prompt", { name })
    : known
      ? t("newGroup.request-group-prompt", { name, group: title })
      : "";
  const onlyInvitation = window !== null && !error && !hasMessage(window.messages);
  const onlyAdmin =
    invitation.onlyAdmin || declinePlan(inviter.management ?? window?.header.capabilities ?? null) === "blocked";

  const target = blockTarget({ direct, peerId, inviterIdHex: inviter.idHex, ownAccountIdHex: accountIdHex });
  const blocking = async (reporting: boolean) => {
    if (target === null) return;
    await blockList.block(target, reporting);
    // MDK hides a request from somebody blocked: it is gone from the list, and so from here.
    if (blockList.isBlocked(target)) close();
  };
  const busy = inFlight !== null;

  const intro = (
    <div className="invitation-intro" data-testid="invitation-intro">
      <ChatAvatar chat={chat} size={132} />
      <h3 className="invitation-name title-cut">{title}</h3>
    </div>
  );

  return {
    pending,
    intro,
    subtitle: showsNotInContacts(direct, following) ? t("newGroup.not-in-contacts") : null,
    prompt: onlyInvitation ? (
      <div className="invitation-empty">
        {intro}
        <p className="invitation-prompt" data-testid="invitation-prompt">
          {prompt}
        </p>
      </div>
    ) : null,
    answer: (
      <>
        {!accepted && (
          <footer className="invitation-answer" data-testid="invitation">
            <p role="status" data-testid="invitation-text">
              {onlyAdmin ? t("newGroup.request-only-admin") : sentence}
            </p>
            <div className="invitation-buttons">
              {!onlyAdmin && target !== null && !blockList.isBlocked(target) && (
                <Button
                  emphasis="danger-text"
                  disabled={busy || !blockList.canMutate(target)}
                  data-testid="block-request"
                  onClick={() => setAskingToBlock(true)}
                >
                  {t("safety.block")}
                </Button>
              )}
              {!onlyAdmin && (
                <Button
                  emphasis="secondary"
                  loading={inFlight === "declining"}
                  disabled={inFlight === "accepting"}
                  data-testid="decline-invitation"
                  onClick={invitation.decline}
                >
                  {t(direct ? "newGroup.delete" : "newGroup.decline")}
                </Button>
              )}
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
          // The app steps down by itself, and does not say so (5.2.12).
          <ConfirmDialog
            title={t(direct ? "newGroup.request-delete-title" : "newGroup.request-decline-title")}
            message={direct ? t("newGroup.request-left-person", { name }) : t("newGroup.request-left-group")}
            action={{ label: t(direct ? "newGroup.delete" : "newGroup.decline"), destructive: true }}
            onConfirm={invitation.stepDownAndDecline}
            onClose={invitation.cancelStepDown}
            data-testid="step-down"
          />
        )}
        {askingToBlock && target !== null && (
          <BlockDialog
            blocking
            team={team}
            onBlock={(reporting) => void blocking(reporting)}
            onClose={() => setAskingToBlock(false)}
          />
        )}
        <AdvisoryPrompt prompter={invitation.prompter} />
      </>
    ),
  };
}
