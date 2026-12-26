// SPDX-License-Identifier: AGPL-3.0-only
// The call log of boards 1.7.1 (m-calls) and 2.1.6 (d-calls): All and Missed, a row per call with a button that calls
// back, and New call beside the title. White Noise has no calls: the rows come from the call signals the back end keeps
// (src-tauri/src/calls/history.rs, after Pika's crates/pika-marmot-runtime/src/call.rs at dd226e2). The design's "Create a
// call link" row is left out: call links wait for Brian (#999).
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApp, useListView, useNavigation } from "../../../app/context";
import type { CallLogEntry, PresentedChatRow } from "../../../backend/backend";
import { useLanguage, useT, userFacingError } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { classes, EmptyState, ErrorState, Icon, IconButton, LoadingState, Spinner, useLatest } from "../../../ui";
import { ChatAvatar } from "../../chats/ChatAvatar";
import { titleOf } from "../../chats/preview";
import { type ChatScope, useChatScope } from "../../chats/useChats";
import { useCallsEnabled } from "../enabled";
import { requestCall, useCallsOffered } from "../entry";
import "./callLog.css";
import { CallsOff } from "./CallsOff";
import { directionIcon, isMissed, listLabel, listTime } from "./format";
import { NewCallSheet } from "./NewCallSheet";
import { useCallBack } from "./useCallBack";
import { useCallLog } from "./useCallLog";
import { useLogChats } from "./useLogChats";

/** The account's scope, once there is one. */
function WithScope({ children }: { children: (scope: ChatScope) => ReactNode }) {
  const t = useT();
  const { state, reload } = useChatScope();
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") return <ErrorState title={userFacingError(state.error)} onRetry={reload} />;
  if (!state.data) return <ErrorState title={t("errors.unknown-account")} />;
  return children(state.data);
}

/** The list of the Calls section. */
export function CallLogList() {
  if (!useCallsEnabled()) return <CallsOff />;
  return <WithScope>{(scope) => <CallLog key={scope.scopeId} scope={scope} />}</WithScope>;
}

function CallLog({ scope: { scopeId, accountIdHex } }: { scope: ChatScope }) {
  const t = useT();
  const callable = useCallBack(scopeId, accountIdHex);
  const [missedOnly, setMissedOnly] = useState(false);
  useListView(missedOnly, () => setMissedOnly(false));
  const { state, loadMore, retry } = useCallLog(scopeId, { missedOnly });
  const phone = useLayout().columns === 1;
  const rows = state.status === "ready" ? state.rows : [];
  const chats = useLogChats(
    scopeId,
    rows.map((row) => row.groupIdHex),
  );

  let body: ReactNode;
  if (state.status === "loading") body = <LoadingState />;
  else if (state.status === "failed") body = <ErrorState title={userFacingError(state.error)} onRetry={retry} />;
  else if (rows.length === 0) {
    // On a computer the pane says that there are none, so that the window says it once.
    body = missedOnly ? (
      <EmptyState icon="phone" title={t("calls.log-no-missed")} />
    ) : (
      phone && <EmptyState icon="phone" title={t("calls.empty")} />
    );
  } else {
    body = (
      <ul className="call-log-rows" data-testid="call-log-rows">
        {rows.map((entry) => (
          <CallLogRow
            key={`${entry.groupIdHex}/${entry.callId}`}
            entry={entry}
            chat={chats.get(entry.groupIdHex)}
            callable={callable(chats.get(entry.groupIdHex))}
          />
        ))}
        {state.more && <MoreRows loading={state.loadingMore} onVisible={loadMore} />}
      </ul>
    );
  }

  return (
    <div className="call-log" data-testid="call-log" data-filter={missedOnly ? "missed" : "all"}>
      <div role="group" aria-label={t("calls.log-filters")} className="ui-chips call-log-chips" data-testid="call-log-chips">
        <Chip pressed={!missedOnly} label={t("calls.log-all")} testId="call-log-all" onClick={() => setMissedOnly(false)} />
        <Chip pressed={missedOnly} label={t("calls.log-missed-chip")} testId="call-log-missed" onClick={() => setMissedOnly(true)} />
      </div>
      {body}
    </div>
  );
}

function Chip({ pressed, label, testId, onClick }: { pressed: boolean; label: string; testId: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={pressed} data-testid={testId} onClick={onClick}>
      <span>{label}</span>
    </button>
  );
}

/** At the end of the list: the next page is read once this comes into view. */
function MoreRows({ loading, onVisible }: { loading: boolean; onVisible: () => void }) {
  const t = useT();
  const mark = useRef<HTMLLIElement>(null);
  const visible = useLatest(onVisible);
  useEffect(() => {
    const element = mark.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) visible.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <li ref={mark} className="call-log-more" data-testid="call-log-more" aria-busy={loading}>
      {loading ? <Spinner /> : <span className="ui-visually-hidden">{t("calls.log-more")}</span>}
    </li>
  );
}

function CallLogRow({ entry, chat, callable }: { entry: CallLogEntry; chat: PresentedChatRow | undefined; callable: boolean }) {
  const t = useT();
  const { locale } = useLanguage();
  const { navigation } = useApp();
  const selected = useNavigation().items.calls === entry.groupIdHex;
  const name = chat ? titleOf(chat, t) : "";
  const group = chat?.row.conversationKind === "group";
  const missed = isMissed(entry);
  return (
    <li
      className={classes("call-log-row", missed && "call-log-row-missed")}
      data-testid={`call-log-row-${entry.callId}`}
      data-outcome={entry.outcome}
      data-selected={selected || undefined}
    >
      <button
        type="button"
        className="call-log-open"
        aria-current={selected ? "true" : undefined}
        data-testid={`call-log-open-${entry.callId}`}
        onClick={() => navigation.select(entry.groupIdHex)}
      >
        <span className="call-log-avatar">{chat ? <ChatAvatar chat={chat} size={48} /> : <span className="call-log-avatar-blank" />}</span>
        <span className="call-log-text">
          <span className="call-log-name" data-testid="call-log-name">
            {name}
          </span>
          <span className="call-log-kind" data-testid="call-log-kind">
            <Icon name={directionIcon(entry)} size={14} stroke={2.2} />
            <span>{listLabel(entry, group, t)}</span>
          </span>
        </span>
        <span className="call-log-time" data-testid="call-log-time">
          {listTime(entry.startedAtMs, new Date(), locale, t)}
        </span>
      </button>
      {callable && (
        <IconButton
          icon={entry.video ? "video" : "phone"}
          label={t("calls.call-back", { name })}
          data-testid={`call-back-${entry.callId}`}
          onClick={() => requestCall({ groupIdHex: entry.groupIdHex, video: entry.video })}
        />
      )}
    </li>
  );
}

/** New call, beside the title: the people picker. Not in a build that cannot make calls (`callsAvailable`). */
export function NewCallButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!useCallsOffered()) return null;
  return (
    <>
      <IconButton icon="phone" label={t("calls.new-call")} data-testid="new-call" onClick={() => setOpen(true)} />
      {open && <NewCallSheet onClose={() => setOpen(false)} />}
    </>
  );
}
