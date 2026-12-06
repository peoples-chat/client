// SPDX-License-Identifier: AGPL-3.0-only
// New call of boards 1.7.1 and 2.1.6: the people picker of New chat (whitenoise-ios/whitenoise-ios/Chats/NewChatFlowView.swift,
// by way of people/NewChat.tsx), and a voice call to whoever is chosen, in the direct chat with them. MDK finds that chat,
// or starts it, in one step (startDirectConversation), as New chat does for "message".
import { useMemo, useRef, useState } from "react";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useT, userFacingError } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { classes, ErrorState, LoadingState, SearchField, Sheet, toasts } from "../../../ui";
import { defaultTimerSeconds } from "../../chats/preferences";
import { type ChatScope, useChatScope } from "../../chats/useChats";
import { wasLeft } from "../../people/useDirectChat";
import { PeopleList, StartingMark } from "../../people/PeopleList";
import type { Person } from "../../people/usePeople";
import { usePeople } from "../../people/usePeople";
import "../../people/people.css";
import { requestCall } from "../entry";

export function NewCallSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { state, reload } = useChatScope();
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title={t("calls.new-call")} dismissible={!busy} onClose={onClose} data-testid="new-call-sheet">
      <div className="new-chat">
        {state.status === "loading" && <LoadingState />}
        {state.status === "failed" && <ErrorState title={userFacingError(state.error)} onRetry={reload} />}
        {state.status === "ready" && state.data && (
          <Pick key={state.data.scopeId} scope={state.data} onBusy={setBusy} onClose={onClose} />
        )}
        {state.status === "ready" && !state.data && <ErrorState title={t("errors.unknown-account")} />}
      </div>
    </Sheet>
  );
}

function Pick({ scope: { scopeId, accountIdHex }, onBusy, onClose }: { scope: ChatScope; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const t = useT();
  const { commands } = useBackend();
  const phone = useLayout().columns === 1;
  const [query, setQuery] = useState("");
  const excluded = useMemo(() => [accountIdHex], [accountIdHex]);
  const people = usePeople(scopeId, query, excluded);
  const [calling, setCalling] = useState<string | null>(null);
  /** At once: a second tap must not start a second chat or call. */
  const running = useRef(false);

  const call = async (person: Person) => {
    if (running.current) return;
    running.current = true;
    setCalling(person.accountIdHex);
    onBusy(true);
    try {
      // A chat this creates starts with the device's default timer (m-privacy); an existing one keeps its own.
      const groupIdHex = await unwrap(commands.startDirectConversation(scopeId, person.memberRef, defaultTimerSeconds()));
      // The call overlay places the call and comes up over the app; the picker is done. A refusal is the overlay's toast.
      if (await requestCall({ groupIdHex, video: false })) onClose();
    } catch (error) {
      if (!wasLeft(error)) toasts.error({ title: userFacingError(error) });
    } finally {
      running.current = false;
      setCalling(null);
      onBusy(false);
    }
  };

  const busy = calling !== null;
  return (
    <>
      <div className="new-chat-search">
        <SearchField
          prompt={t("people.search-prompt")}
          query={query}
          onChange={setQuery}
          focusesOnAppear={!phone}
          data-testid="new-call-search"
        />
      </div>
      <div className={classes("new-chat-list", busy && "new-chat-busy")} aria-busy={busy} data-testid="new-call-list">
        <PeopleList
          people={people}
          query={query}
          scopeId={scopeId}
          emptyHint={t("people.empty-hint-paste")}
          trailing={(person) => calling === person.accountIdHex && <StartingMark />}
          onSelect={(person) => void call(person)}
        />
      </div>
    </>
  );
}
