// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/share/
// ShareChatPickerFullScreen.kt, ShareChatPickerChrome.kt, DestinationPickerSearch.kt and ShareTargetRow.kt ("Share to": the
// active account's chats, searchable; one is chosen, and what was shared goes into its composer), and share/
// ShareImportStatus.kt (what could not be read is said)
// What another app shared with this one: the user chooses the chat it goes to. It waits until somebody is signed in and the
// app is unlocked.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp, useSession } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t as translate, useT } from "../../i18n";
import { ListRow, LoadingState, SearchField, Sheet, toasts } from "../../ui";
import { ChatAvatar } from "../chats/ChatAvatar";
import { departureOf, titleOf } from "../chats/preview";
import { allChatsQuery, useChatScope, useChatSearch, useChatWindow } from "../chats/useChats";
import { appLockOf } from "../lock/appLock";
import { asPicked, dropShare, type HandedOver, handOver } from "./incoming";
import "./share.css";

/** As many chats as the sheet shows; search finds the others. */
const shownChats = 50;

export function IncomingShare() {
  const backend = useBackend();
  const { presentChat } = useApp();
  const { phase, activeAccountRef } = useSession();
  const lock = appLockOf(backend);
  const locked = useSyncExternalStore(lock.subscribe, () => lock.state().locked);
  const [share, setShownShare] = useState<HandedOver | null>(null);
  /** The share being placed, for the callbacks: a state updater must not release files, StrictMode runs it twice. */
  const held = useRef<HandedOver | null>(null);
  const setShare = useCallback((next: HandedOver | null) => {
    held.current = next;
    setShownShare(next);
  }, []);

  const take = useCallback(() => {
    backend.commands.takeIncomingShare().then(
      (incoming) => {
        if (incoming === null) return;
        if (incoming.failed > 0) toasts.error({ title: translate("share.picked-unreadable") });
        const next = asPicked(incoming);
        if (next.text === null && next.files.length === 0) return;
        // A newer share replaces one that is still being placed.
        if (held.current) dropShare(backend, held.current);
        setShare(next);
      },
      () => {},
    );
  }, [backend, setShare]);
  useEffect(take, [take]);
  useBackendEvent("shareReceived", take);

  if (!share || phase.kind !== "ready" || activeAccountRef === null || locked) return null;
  return (
    <ShareTo
      onClose={() => {
        dropShare(backend, share);
        setShare(null);
      }}
      onChoose={(groupIdHex) => {
        handOver(backend, groupIdHex, share);
        setShare(null);
        presentChat({ groupIdHex, accountRef: activeAccountRef });
      }}
    />
  );
}

function ShareTo({ onChoose, onClose }: { onChoose: (groupIdHex: string) => void; onClose: () => void }) {
  const t = useT();
  const { state } = useChatScope();
  const [query, setQuery] = useState("");
  const scopeId = state.status === "ready" ? state.data?.scopeId : undefined;
  return (
    <Sheet title={t("share.share-to")} onClose={onClose} data-testid="share-to">
      <div className="share-to-search">
        <SearchField prompt={t("chats.search")} query={query} onChange={setQuery} data-testid="share-to-search" />
      </div>
      {scopeId === undefined ? <LoadingState /> : <Destinations scopeId={scopeId} query={query} onChoose={onChoose} />}
    </Sheet>
  );
}

function Destinations({ scopeId, query, onChoose }: { scopeId: string; query: string; onChoose: (groupIdHex: string) => void }) {
  const t = useT();
  const searching = query.trim() !== "";
  const { search } = useChatSearch(scopeId, query);
  // The chats only: the groups you left take no message.
  const found = searching && search.phase === "ready" ? search.query : null;
  const chats = useChatWindow(scopeId, found ?? allChatsQuery, shownChats);
  if (searching && search.phase === "searching") return <LoadingState />;
  if (searching && (search.phase === "failed" || found === null)) {
    return <p className="share-to-note">{t(search.phase === "failed" ? "chats.search-failed" : "chats.no-results")}</p>;
  }
  if (!chats.list) return <LoadingState />;
  // Only chats that can take a message: not an invitation, not one being left.
  const rows = chats.list.rows.filter((chat) => departureOf(chat) === null).slice(0, shownChats);
  if (rows.length === 0) return <p className="share-to-note">{t("chats.empty")}</p>;
  return (
    <ul className="share-to-list" aria-label={t("share.share-to")}>
      {rows.map((chat: PresentedChatRow) => (
        <li key={chat.row.groupIdHex}>
          <ListRow
            avatar={<ChatAvatar chat={chat} size={40} />}
            label={titleOf(chat, t)}
            data-testid={`share-to-${chat.row.groupIdHex}`}
            onClick={() => onChoose(chat.row.groupIdHex)}
          />
        </li>
      ))}
    </ul>
  );
}
