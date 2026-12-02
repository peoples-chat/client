// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (ChatDestination) and
// whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (EmptyDetailView)
// Beside or over the list: an open chat, or that none is open.
import { type RefObject, useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { useT, userFacingError } from "../../i18n";
import { PaneHeader } from "../../shell/headers";
import { Button, EmptyState, ErrorState, LoadingState } from "../../ui";
import { GroupDetailsButton } from "../groups/details/GroupDetailsButton";
import { GroupStatusCard } from "../groups/lifecycle/GroupStatusCard";
import { Invitation } from "../groups/requests/Invitation";
import { ChatAvatar } from "./ChatRow";
import { departureOf, isDirect, titleOf } from "./preview";
import { type ChatScope, useChatRow, useChatScope, useHasChats } from "./useChats";

/** How long a chat that was just created may take to be in the list. */
const patienceMs = 5000;

export function ChatPane({ id }: { id: string }) {
  const { state, reload } = useChatScope();
  if (state.status === "failed") {
    return (
      <>
        <PaneHeader>{null}</PaneHeader>
        <ErrorState title={userFacingError(state.error)} onRetry={reload} />
      </>
    );
  }
  if (state.status === "ready" && state.data) return <OpenChat scope={state.data} id={id} />;
  return (
    <>
      <PaneHeader>{null}</PaneHeader>
      <LoadingState />
    </>
  );
}

/** Of a direct chat it opens the person's profile. `heading` can be given the focus. */
function ChatHeading({ chat, heading }: { chat: PresentedChatRow; heading: RefObject<HTMLHeadingElement | null> }) {
  const t = useT();
  const { navigation } = useApp();
  const { peerId } = chat.presentation;
  const title = titleOf(chat, t);
  const avatar = <ChatAvatar chat={chat} size={40} />;
  if (!isDirect(chat) || !peerId) {
    return (
      <>
        {avatar}
        <h2 ref={heading} className="chat-pane-title" tabIndex={-1} data-testid="chat-title">
          {title}
        </h2>
      </>
    );
  }
  return (
    <h2 ref={heading} className="chat-pane-heading" tabIndex={-1}>
      <button
        type="button"
        className="chat-pane-person"
        aria-haspopup="dialog"
        title={t("profile.open-of", { name: title })}
        data-testid="open-profile"
        onClick={() => navigation.presentProfile(peerId)}
      >
        {avatar}
        <span className="chat-pane-title" data-testid="chat-title">
          {title}
        </span>
      </button>
    </h2>
  );
}

function OpenChat({ scope, id }: { scope: ChatScope; id: string }) {
  const t = useT();
  const chat = useChatRow(scope.scopeId, id);
  const title = useRef<HTMLHeadingElement>(null);
  const [waited, setWaited] = useState(false);
  const missing = chat === undefined;

  useEffect(() => {
    if (!missing || waited) return;
    const timer = setTimeout(() => setWaited(true), patienceMs);
    return () => clearTimeout(timer);
  }, [missing, waited]);

  return (
    <>
      <PaneHeader actions={<GroupDetailsButton chat={chat} />}>
        {chat && <ChatHeading chat={chat} heading={title} />}
      </PaneHeader>
      {chat && departureOf(chat) === "pendingInvite" && (
        <Invitation
          key={chat.row.groupIdHex}
          scope={scope}
          chat={chat}
          onAccepted={() => title.current?.focus()}
        />
      )}
      <GroupStatusCard scope={scope} chat={chat} />
      {/* The conversation goes here. */}
      {missing &&
        (waited ? (
          <EmptyState
            icon="help"
            title={t("chats.unavailable")}
            action={
              <Button size="compact" data-testid="chat-retry" onClick={() => setWaited(false)}>
                {t("ui.retry")}
              </Button>
            }
          >
            {t("chats.unavailable-hint")}
          </EmptyState>
        ) : (
          <LoadingState />
        ))}
    </>
  );
}

export function ChatsEmptyPane({ hasChats }: { hasChats: boolean }) {
  const t = useT();
  if (hasChats) return <EmptyState icon="message" title={t("chats.select")} />;
  return (
    <EmptyState icon="message" title={t("chats.empty")}>
      {t("chats.empty-hint")}
    </EmptyState>
  );
}

/** Says nothing until it is known whether there are chats. */
export function NoChatOpen() {
  const { state } = useChatScope();
  if (state.status !== "ready") return null;
  return state.data ? <NoneOfThem scope={state.data} /> : <ChatsEmptyPane hasChats={false} />;
}

function NoneOfThem({ scope }: { scope: ChatScope }) {
  const hasChats = useHasChats(scope.scopeId);
  return hasChats === null ? null : <ChatsEmptyPane hasChats={hasChats} />;
}
