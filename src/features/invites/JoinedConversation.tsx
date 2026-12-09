// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation links. UI spec P0 card 5 (board 7.1.10): the inviter's first chat with somebody who joined
// by their link, with the encryption line of the design's m-invited-chat.
// What a chat somebody joined by an invite link has: "Mor joined from your invite link" above "Messages and calls here
// are end-to-end encrypted", and "Hi Mor!" and "You made it" above the message field until anything is sent.
import { type ReactNode, useEffect } from "react";
import type { PresentedChatRow } from "../../backend/backend";
import { useT } from "../../i18n";
import { Icon } from "../../ui";
import { titleOf } from "../chats/preview";
import type { Composing } from "../conversation/composer/useComposer";
import { QuickReplies } from "../conversation/composer/QuickReplies";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { joinedChats, joinedReplies, joinerName, useJoinedChat } from "./joined";
import "./invites.css";

/** The two lines at the start of the chat. */
export function JoinedLines({ name }: { name: string | null }) {
  const t = useT();
  return (
    <div className="joined-lines">
      <p className="joined-line" data-testid="invite-joined-line">
        <Icon name="user-plus" size={14} />
        <span>{t("invites.joined-line", { name: name ?? t("invites.someone") })}</span>
      </p>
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

  // Opened: the list's "New" goes.
  const fresh = joined?.fresh === true;
  useEffect(() => {
    if (fresh) joinedChats.open(accountIdHex, groupIdHex);
  }, [fresh, accountIdHex, groupIdHex]);

  if (!joined) return { lines: null, replies: null };
  const { titleSource } = chat.presentation;
  const name = joinerName({
    nickname: nicknameOf(joined.joinerAccountIdHex),
    forName: joined.forName,
    profileName: titleSource === "peerProfile" ? titleOf(chat, t) : null,
  });
  const { window } = composing.open.state;
  // Only once the whole chat is read can it be known that nothing was sent.
  const known = window !== null && !window.hasMoreBefore;
  const canSend = composing.availability?.canSend === true;
  const replies =
    known && !sentAnything(composing, accountIdHex) ? (
      <QuickReplies
        replies={joinedReplies(name, t)}
        disabled={!canSend}
        onPick={(reply) => {
          if (composing.model.sendText(reply, canSend)) onSent();
        }}
      />
    ) : null;
  return { lines: <JoinedLines name={name} />, replies };
}
