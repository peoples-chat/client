// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation links. UI spec P0 card 5 (board 7.1.10): the inviter's first chat with somebody who joined
// by their link, with the encryption line of the design's m-invited-chat.
// What a chat somebody joined by an invite link has: "Mor joined from your invite link" above "Messages and calls here
// are end-to-end encrypted", and "Hi Mor!" and "You made it" above the message field until anything is sent. On the
// joiner's side (card 9, board 7.2.3): "Emil invited you. Say hello.", and "Hi Emil!" and "I am here".
import { type ReactNode, useEffect } from "react";
import type { PresentedChatRow } from "../../backend/backend";
import { useT } from "../../i18n";
import { Icon } from "../../ui";
import { titleOf } from "../chats/preview";
import type { Composing } from "../conversation/composer/useComposer";
import { QuickReplies } from "../conversation/composer/QuickReplies";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { firstName } from "../calls/people";
import { invitedReplies, useInvitedChat } from "./invited";
import { joinedChats, joinedReplies, joinerName, useJoinedChat } from "./joined";
import "./invites.css";

/** The two lines at the start of the chat: the inviter's (7.1.10), or the joiner's (7.2.3) with `invited`. */
export function JoinedLines({ name, invited = false }: { name: string | null; invited?: boolean }) {
  const t = useT();
  const shown = name ?? t("invites.someone");
  return (
    <div className="joined-lines">
      {invited ? (
        <p className="joined-line" data-testid="invited-line">
          <Icon name="user-plus" size={14} />
          <span>{t("invites.invited-line", { name: shown })}</span>
        </p>
      ) : (
        <p className="joined-line" data-testid="invite-joined-line">
          <Icon name="user-plus" size={14} />
          <span>{t("invites.joined-line", { name: shown })}</span>
        </p>
      )}
      <p className="joined-line" data-testid="encrypted-line">
        <Icon name="lock" size={14} />
        <span>{t("invites.encrypted-line")}</span>
      </p>
    </div>
  );
}

/** Whether the account sent anything in the chat: a message of theirs is there, or one is on its way. */
export function sentAnything(composing: Composing, accountIdHex: string): boolean {
  if (composing.state.pending.length > 0) return true;
  const own = accountIdHex.toLowerCase();
  return (composing.open.state.window?.messages ?? []).some(({ timeline }) => timeline.sender.toLowerCase() === own);
}

export interface JoinedParts {
  /** At the start of the chat; null for a chat nobody joined by a link. */
  lines: ReactNode;
  /** Above the composer while nothing was sent; null otherwise. */
  replies: ReactNode;
}

export function useJoinedConversation({
  accountIdHex,
  chat,
  composing,
  onSent,
}: {
  accountIdHex: string;
  chat: PresentedChatRow;
  composing: Composing;
  onSent: () => void;
}): JoinedParts {
  const t = useT();
  useNicknames();
  const { groupIdHex } = chat.row;
  const joined = useJoinedChat(accountIdHex, groupIdHex);
  // Or this account joined it by the other person's link (UI spec P0, card 9).
  const invited = useInvitedChat(accountIdHex, groupIdHex);

  // Opened: the list's "New" goes.
  const fresh = joined?.fresh === true;
  useEffect(() => {
    if (fresh) joinedChats.open(accountIdHex, groupIdHex);
  }, [fresh, accountIdHex, groupIdHex]);

  if (!joined && !invited) return { lines: null, replies: null };
  const { titleSource } = chat.presentation;
  const profileName = titleSource === "peerProfile" ? titleOf(chat, t) : null;
  // The inviter by the first name, as the boards draw "Emil".
  const name = joined
    ? joinerName({ nickname: nicknameOf(joined.joinerAccountIdHex), forName: joined.forName, profileName })
    : (firstName(joinerName({ nickname: invited ? nicknameOf(invited.inviterAccountIdHex) : null, profileName }) ?? undefined) ??
      null);
  const { window } = composing.open.state;
  // Only once the whole chat is read can it be known that nothing was sent.
  const known = window !== null && !window.hasMoreBefore;
  const canSend = composing.availability?.canSend === true;
  const replies =
    known && !sentAnything(composing, accountIdHex) ? (
      <QuickReplies
        replies={joined ? joinedReplies(name, t) : invitedReplies(name, t)}
        disabled={!canSend}
        onPick={(reply) => {
          if (composing.model.sendText(reply, canSend)) onSent();
        }}
      />
    ) : null;
  return { lines: <JoinedLines name={name} invited={!joined} />, replies };
}
