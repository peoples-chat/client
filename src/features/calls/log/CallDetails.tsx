// SPDX-License-Identifier: AGPL-3.0-only
// The pane of the call log on a computer (board 2.1.6, d-calls), and the page a row opens on a phone: the person, Voice
// call, Video call and Message, and the Recent calls with them. White Noise has no calls; the rows come from
// core/crates/domain/src/calls/history.rs (after Pika's crates/pika-marmot-runtime/src/call.rs at dd226e2).
import type { ReactNode } from "react";
import { useApp } from "../../../app/context";
import type { PresentedChatRow } from "../../../backend/backend";
import { useLanguage, useT, userFacingError } from "../../../i18n";
import { PaneHeader } from "../../../shell/headers";
import { useLayout } from "../../../shell/layout";
import { Button, EmptyState, ErrorState, Icon, LoadingState } from "../../../ui";
import { ChatAvatar } from "../../chats/ChatAvatar";
import { titleOf } from "../../chats/preview";
import { type ChatScope, useChatRow, useChatScope } from "../../chats/useChats";
import { profileAddress } from "../../profile/rules";
import { useProfile } from "../../profile/useProfile";
import { useCallsEnabled } from "../enabled";
import { requestCall } from "../entry";
import "./callLog.css";
import { CallsOff } from "./CallsOff";
import { detailLabel, detailTime, directionIcon, durationLabel, isMissed } from "./format";
import { useCallBack } from "./useCallBack";
import { useCallLog } from "./useCallLog";

/** Rows of the Recent calls. */
export const RECENT_CALLS = 20;

function WithScope({ children }: { children: (scope: ChatScope) => ReactNode }) {
  const t = useT();
  const { state, reload } = useChatScope();
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") return <ErrorState title={userFacingError(state.error)} onRetry={reload} />;
  if (!state.data) return <ErrorState title={t("errors.unknown-account")} />;
  return children(state.data);
}

/** What a row of the log opens: the chat `id`'s calls. */
export function CallDetailsPane({ id }: { id: string }) {
  const { columns } = useLayout();
  const enabled = useCallsEnabled();
  // Turned off after a row was opened: a phone says so where the row was; a computer's list beside it says it.
  if (!enabled)
    return columns === 1 ? (
      <>
        <PaneHeader>{null}</PaneHeader>
        <CallsOff />
      </>
    ) : null;
  return (
    <>
      {columns === 1 && <PaneHeader>{null}</PaneHeader>}
      <WithScope>{(scope) => <Details key={`${scope.scopeId}/${id}`} scope={scope} groupIdHex={id} />}</WithScope>
    </>
  );
}

/**
 * A computer's pane with no row chosen: the newest call's person, as d-calls draws it; or that there are none. Without
 * the account's scope it is empty: the list beside it says why, once.
 */
export function CallsEmptyPane() {
  const { state } = useChatScope();
  const enabled = useCallsEnabled();
  if (!enabled || state.status !== "ready" || !state.data) return null;
  return <Newest key={state.data.scopeId} scope={state.data} />;
}

function Newest({ scope }: { scope: ChatScope }) {
  const t = useT();
  const { state } = useCallLog(scope.scopeId, { pageSize: 1 });
  if (state.status === "loading") return null;
  const newest = state.status === "ready" ? state.rows[0] : undefined;
  if (!newest) return <EmptyState icon="phone" title={t("calls.empty")} />;
  return <Details key={newest.groupIdHex} scope={scope} groupIdHex={newest.groupIdHex} />;
}

function Details({ scope: { scopeId, accountIdHex }, groupIdHex }: { scope: ChatScope; groupIdHex: string }) {
  const t = useT();
  const chat = useChatRow(scopeId, groupIdHex);
  const callable = useCallBack(scopeId, accountIdHex);
  if (!chat) return <LoadingState />;
  return (
    <div className="call-details" data-testid="call-details" data-group={groupIdHex}>
      <ChatAvatar chat={chat} size={96} />
      <h2 className="call-details-name title-cut" data-testid="call-details-name">
        {titleOf(chat, t)}
      </h2>
      {chat.presentation.peerId && <PeerAddress peerId={chat.presentation.peerId} />}
      <Actions calls={callable(chat)} chat={chat} />
      <RecentCalls scopeId={scopeId} groupIdHex={groupIdHex} />
    </div>
  );
}

/** The address the other person's profile declares, under their name (d-calls: "astrid@peoples.chat"). */
function PeerAddress({ peerId }: { peerId: string }) {
  const { state } = useProfile(peerId);
  const address = state.status === "ready" ? profileAddress(state.data.profile?.nip05) : null;
  if (address === null) return null;
  return (
    <div className="call-details-address" data-testid="call-details-address">
      {address}
    </div>
  );
}

/** Voice call and Video call where the chat itself offers a call (useCallBack), and Message. */
function Actions({ calls, chat }: { calls: boolean; chat: PresentedChatRow }) {
  const t = useT();
  const { presentChat } = useApp();
  const groupIdHex = chat.row.groupIdHex;
  return (
    <div className="call-details-actions">
      {calls && (
        <Button icon="phone" size="compact" data-testid="call-details-voice" onClick={() => requestCall({ groupIdHex, video: false })}>
          {t("calls.voice-call")}
        </Button>
      )}
      {calls && (
        <Button
          icon="video"
          size="compact"
          emphasis="secondary"
          data-testid="call-details-video"
          onClick={() => requestCall({ groupIdHex, video: true })}
        >
          {t("calls.video-call")}
        </Button>
      )}
      <Button
        icon="message"
        size="compact"
        emphasis={calls ? "secondary" : "primary"}
        data-testid="call-details-message"
        onClick={() => presentChat({ groupIdHex })}
      >
        {t("calls.message")}
      </Button>
    </div>
  );
}

function RecentCalls({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const t = useT();
  const { locale } = useLanguage();
  const { state, retry } = useCallLog(scopeId, { groupIdHex, pageSize: RECENT_CALLS });
  let body: ReactNode;
  if (state.status === "loading") body = <LoadingState />;
  else if (state.status === "failed") body = <ErrorState title={userFacingError(state.error)} onRetry={retry} />;
  else if (state.rows.length === 0) body = <p className="call-recent-none">{t("calls.no-recent-calls")}</p>;
  else {
    const now = new Date();
    body = (
      <ul className="call-recent-rows">
        {state.rows.map((entry) => (
          <li
            key={entry.callId}
            className="call-recent-row"
            data-testid={`call-recent-${entry.callId}`}
            data-missed={isMissed(entry) || undefined}
          >
            <Icon name={directionIcon(entry)} size={18} />
            <span className="call-recent-kind">{detailLabel(entry, t)}</span>
            <span className="call-recent-when">{detailTime(entry.startedAtMs, now, locale, t)}</span>
            <span className="call-recent-length">{durationLabel(entry.durationSecs, t)}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section className="call-recent" aria-labelledby={`recent-${groupIdHex}`} data-testid="call-recent">
      <h3 id={`recent-${groupIdHex}`}>{t("calls.recent-calls")}</h3>
      {body}
    </section>
  );
}
