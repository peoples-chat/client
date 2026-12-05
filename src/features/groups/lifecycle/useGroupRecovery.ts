// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/GroupRecoveryModel.swift
// What a conversation shows about being in step with its group: syncing that stopped, relays that refused a change, offers
// to rejoin. Every decision is MDK's to check again.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  GroupCommitRefusedRelay,
  GroupConversationSnapshot,
  GroupRecoveryStatus,
  GroupRejoinInvitation,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { t, userFacingError } from "../../../i18n";
import { useLatest } from "../../../ui";
import { containsDisplayedOffer } from "./presentation";

export interface GroupRecovery {
  status: GroupRecoveryStatus | null;
  /** The group as it was read last, for a leave that cannot finish and the end of the group. */
  snapshot: GroupConversationSnapshot | null;
  /** The status could not be read. What was read before stays. */
  errorMessage: string | null;
  syncParked: boolean;
  retryingSync: boolean;
  syncRetryError: string | null;
  refusedRelays: GroupCommitRefusedRelay[];
  dismissingRefusal: boolean;
  refusalDismissError: string | null;
  /** A rejoin decision is on its way. */
  busy: boolean;
  refresh: () => Promise<void>;
  retrySync: () => Promise<void>;
  dismissRefusal: () => Promise<void>;
  /** True when MDK took it. */
  decide: (offer: GroupRejoinInvitation, confirm: boolean) => Promise<boolean>;
}

/**
 * `reads` is false for a group that is not read, such as one the account is only invited to. `epoch` is the group's epoch
 * as the open conversation shows it, when there is one.
 */
export function useGroupRecovery(
  scopeId: string,
  accountIdHex: string,
  groupIdHex: string,
  reads = true,
  epoch: string | null = null,
): GroupRecovery {
  const { commands } = useBackend();
  const [status, setStatus] = useState<GroupRecoveryStatus | null>(null);
  const [snapshot, setSnapshot] = useState<GroupConversationSnapshot | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncParked, setSyncParked] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [syncRetryError, setSyncRetryError] = useState<string | null>(null);
  const [refusedRelays, setRefusedRelays] = useState<GroupCommitRefusedRelay[]>([]);
  const [dismissingRefusal, setDismissingRefusal] = useState(false);
  const [refusalDismissError, setRefusalDismissError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Each read and each action is newer than the reads before it: an older answer is dropped. */
  const ticket = useRef(0);
  const generation = useRef(0);
  /** The status shown, for the callbacks. */
  const statusRef = useLatest(status);

  const refresh = useCallback(async () => {
    if (!reads) return;
    const context = generation.current;
    const mine = ++ticket.current;
    const [recovery, group, delivery] = await Promise.allSettled([
      unwrap(commands.groupRecoveryStatus(scopeId, groupIdHex)),
      unwrap(commands.groupConversationSnapshot(scopeId, groupIdHex)),
      unwrap(commands.groupCommitDelivery(scopeId, groupIdHex)),
    ]);
    if (context !== generation.current || mine !== ticket.current) return;
    // A failed read keeps the last answer; the next change of the group reads again.
    if (delivery.status === "fulfilled") setRefusedRelays(delivery.value?.refusedRelays ?? []);
    if (group.status === "fulfilled") {
      setSnapshot(group.value);
      const parked = group.value.details.mlsState.convergenceParked;
      setSyncParked(parked);
      if (!parked) setSyncRetryError(null);
    }
    if (recovery.status === "fulfilled") {
      if (recovery.value.groupIdHex !== groupIdHex) return;
      setStatus(recovery.value);
      setErrorMessage(null);
    } else {
      // An offer that is shown stays to be looked at; MDK checks every decision again.
      setErrorMessage(t("groupLifecycle.recovery-check-failed"));
    }
  }, [commands, scopeId, groupIdHex, reads]);

  useEffect(() => {
    generation.current += 1;
    setStatus(null);
    setSnapshot(null);
    setErrorMessage(null);
    setSyncParked(false);
    setRetryingSync(false);
    setSyncRetryError(null);
    setRefusedRelays([]);
    setDismissingRefusal(false);
    setRefusalDismissError(null);
    setBusy(false);
    void refresh();
    const context = generation.current;
    return () => {
      if (generation.current === context) generation.current += 1;
    };
  }, [refresh]);

  useBackendEvent("groupStateUpdated", (event) => {
    if (event.accountIdHex === accountIdHex && event.groupIdHex === groupIdHex) void refresh();
  });

  // A change another member made (a timer, a name, the end of the group) comes as a commit, which moves the epoch and
  // brings no `groupStateUpdated`: the group is read again then. The first epoch comes as the conversation opens, when the
  // group was just read.
  const seenEpoch = useRef(epoch);
  useEffect(() => {
    if (seenEpoch.current === epoch) return;
    const moved = seenEpoch.current !== null && epoch !== null;
    seenEpoch.current = epoch;
    if (moved) void refresh();
  }, [epoch, refresh]);

  /** Runs an action of the user, and reads again after it. False when the screen moved on meanwhile. */
  async function act(work: () => Promise<unknown>, onError: (error: unknown) => void): Promise<boolean> {
    const context = generation.current;
    ticket.current += 1;
    try {
      await work();
    } catch (error) {
      if (context !== generation.current) return false;
      onError(error);
      return false;
    }
    return context === generation.current;
  }

  async function retrySync() {
    if (retryingSync) return;
    const context = generation.current;
    setRetryingSync(true);
    setSyncRetryError(null);
    await act(
      () => unwrap(commands.retryGroupConvergence(scopeId, groupIdHex)),
      (error) => setSyncRetryError(userFacingError(error, t("groupLifecycle.sync-retry-failed"))),
    );
    if (context !== generation.current) return;
    setRetryingSync(false);
    // As White Noise: the status is read again also after a failed retry.
    await refresh();
  }

  async function dismissRefusal() {
    if (dismissingRefusal) return;
    const context = generation.current;
    setDismissingRefusal(true);
    setRefusalDismissError(null);
    const done = await act(
      () => unwrap(commands.acknowledgeGroupCommitUndelivered(scopeId, groupIdHex)),
      (error) => setRefusalDismissError(userFacingError(error, t("groupLifecycle.refusal-dismiss-failed"))),
    );
    if (context !== generation.current) return;
    setDismissingRefusal(false);
    if (done) await refresh();
  }

  async function decide(offer: GroupRejoinInvitation, confirm: boolean): Promise<boolean> {
    const shown = statusRef.current;
    if (busy || !shown || !containsDisplayedOffer(offer, shown)) return false;
    const context = generation.current;
    setBusy(true);
    setErrorMessage(null);
    ticket.current += 1;
    try {
      if (confirm) {
        const next = await unwrap(commands.confirmGroupRejoin(scopeId, offer.welcomeIdHex, offer.localStateToken));
        if (context !== generation.current) return false;
        ticket.current += 1;
        setStatus(next);
      } else {
        await unwrap(commands.declineGroupRejoin(scopeId, offer.welcomeIdHex));
        if (context !== generation.current) return false;
        ticket.current += 1;
        setStatus((current) =>
          current && {
            ...current,
            rejoinInvitations: current.rejoinInvitations.filter((shown) => shown.welcomeIdHex !== offer.welcomeIdHex),
          },
        );
      }
      return true;
    } catch {
      if (context !== generation.current) return false;
      await refresh();
      if (context !== generation.current) return false;
      setErrorMessage(t("groupLifecycle.rejoin-failed"));
      return false;
    } finally {
      if (context === generation.current) setBusy(false);
    }
  }

  return {
    status,
    snapshot,
    errorMessage,
    syncParked,
    retryingSync,
    syncRetryError,
    refusedRelays,
    dismissingRefusal,
    refusalDismissError,
    busy,
    refresh,
    retrySync,
    dismissRefusal,
    decide,
  };
}
