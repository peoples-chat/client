// SPDX-License-Identifier: AGPL-3.0-only
// "Call in progress … Join" (boards 1.5.7 m-group-chat and 2.1.3 d-group, #1013): a group call that goes on without this
// account, which it can join. White Noise has no calls; the call's states are the back end's (core/crates/calls/src/
// machine.rs, `joinable`, docs/calls.md "Groups"), and joining is `acceptCall`.
import { useEffect, useState } from "react";
import { unwrap } from "../../backend/call";
import type { Call, CallList } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useT, userFacingError } from "../../i18n";
import { Button, Icon, toasts } from "../../ui";
import "./calls.css";
import { MAX_IN_CALL } from "./machine";
import { useCallNames, useListOf } from "./people";

/** The account's calls, as the back end lists them, while mounted. */
export function useCallList(scopeId: string): readonly Call[] {
  const backend = useBackend();
  const [latest, setLatest] = useState<{ scopeId: string; calls: readonly Call[] }>({ scopeId, calls: [] });
  useEffect(() => {
    const shown = ({ calls }: CallList) => setLatest({ scopeId, calls });
    return followSubscription<CallList>(backend, (channel) => backend.commands.openCallChanges(scopeId, channel), {
      onSnapshot: shown,
      onUpdate: shown,
    });
  }, [backend, scopeId]);
  return latest.scopeId === scopeId ? latest.calls : [];
}

/**
 * Over a group chat while a call goes on there without this account: who is talking, and Join. A call with
 * `MAX_IN_CALL` people in it says it is full, and Join is off.
 */
export function CallBanner({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const t = useT();
  const backend = useBackend();
  const calls = useCallList(scopeId);
  const call = calls.find(
    (candidate) =>
      candidate.state.type === "joinable" && candidate.groupIdHex.toLowerCase() === groupIdHex.toLowerCase(),
  );
  const talking = call?.participants.map(({ accountIdHex }) => accountIdHex) ?? [];
  const nameOf = useCallNames(talking);
  const listOf = useListOf();
  const [joining, setJoining] = useState(false);
  if (!call) return null;
  const full = talking.length >= MAX_IN_CALL;
  const names = talking.map(nameOf);
  const who = full
    ? t("calls.full")
    : names.length === 1
      ? t("calls.talking-one", { name: names[0] ?? "" })
      : t("calls.talking-many", { names: listOf(names) });
  const join = async () => {
    setJoining(true);
    try {
      await unwrap(backend.commands.acceptCall(scopeId, call.callId));
    } catch (reason) {
      toasts.error({ title: userFacingError(reason) });
    } finally {
      setJoining(false);
    }
  };
  return (
    <div
      className="call-banner"
      role="region"
      aria-label={t("calls.in-progress")}
      data-testid="call-banner"
      data-call-id={call.callId}
      data-full={full}
    >
      <span className="call-banner-icon">
        <Icon name={call.video ? "video" : "phone"} size={20} />
      </span>
      <div className="call-banner-text">
        <span className="call-banner-title">{t("calls.in-progress")}</span>
        <span className="call-banner-who" data-testid="call-banner-who">
          {who}
        </span>
      </div>
      <Button size="compact" disabled={full} loading={joining} onClick={() => void join()} data-testid="call-banner-join">
        {t("calls.join")}
      </Button>
    </div>
  );
}
