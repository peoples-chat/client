// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (ChatDestination) and
// whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (EmptyDetailView)
// Beside or over the list: an open chat with its conversation, or that none is open.
import { useEffect, useRef, useState } from "react";
import { useT, userFacingError } from "../../i18n";
import { PaneHeader } from "../../shell/headers";
import { Button, EmptyState, ErrorState, LoadingState } from "../../ui";
import { Conversation } from "../conversation/Conversation";
import { RadioChannelPane } from "../radio/ChannelPane";
import { radioChannelIndex } from "../radio/channels";
import { useOtherChats } from "./dayOne";
import { BringPeoplePane, type PaneSteps } from "./FirstRun";
import { type ChatScope, useChatRow, useChatScope } from "./useChats";

/** How long a chat that was just created may take to be in the list. */
const patienceMs = 5000;

export function ChatPane({ id }: { id: string }) {
  // A radio channel from the Radio channels filter (#510) is not one of MDK's chats.
  const channel = radioChannelIndex(id);
  if (channel !== null) return <RadioChannelPane key={channel} index={channel} />;
  return <MdkChatPane id={id} />;
}

function MdkChatPane({ id }: { id: string }) {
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
      {chat ? (
        <Conversation key={chat.row.groupIdHex} scope={scope} chat={chat} heading={title} />
      ) : (
        <PaneHeader>{null}</PaneHeader>
      )}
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

/**
 * Says nothing until it is known whether there are chats. While the note to self is a profile's only chat, "Bring your
 * people" (#396, 7.1.12); a signed-in profile is never told "No chats yet".
 */
export function NoChatOpen({ steps = {} }: { steps?: PaneSteps }) {
  const { state } = useChatScope();
  if (state.status !== "ready") return null;
  return state.data ? <NoneOfThem scope={state.data} steps={steps} /> : <ChatsEmptyPane hasChats={false} />;
}

function NoneOfThem({ scope, steps }: { scope: ChatScope; steps: PaneSteps }) {
  const others = useOtherChats(scope.scopeId);
  if (others === null) return null;
  return others === 0 ? <BringPeoplePane {...steps} /> : <ChatsEmptyPane hasChats />;
}
