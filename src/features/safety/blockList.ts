// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/BlockedUsersModel.swift, Settings/BlockUserSection.swift
// (Block and Report's report after a Retry) and Group/ModerationReport.swift (ModerationReportSender), and
// whitenoise-mac/whitenoise-mac/Features/Safety/BlockedUsersViewModel.swift and ModerationReporter.swift
// The account's block list, as MDK publishes it, and the two changes. One per account scope, shared by every screen that
// shows it, as the Mac's `AccountScope` owns one: a change that was not confirmed holds them all.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Backend, BlockedUser, BlockListSnapshot } from "../../backend/backend";
import { hasCode, unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { presentError, t, userFacingError } from "../../i18n";
import { toasts } from "../../ui";
import { isNewerRevision, normalizedAccountId, teamOutcome } from "./rules";

export interface BlockIntent {
  accountIdHex: string;
  blocked: boolean;
}

export interface BlockListState {
  users: readonly BlockedUser[];
  /** The live list came. Changes wait for it. */
  loaded: boolean;
  /** The change being published. */
  saving: BlockIntent | null;
  /** A relay may have this change: only the same change again can tell, so nothing else is allowed meanwhile. */
  uncertain: BlockIntent | null;
  /** What to show, in words. */
  error: string | null;
}

export type BlockResult = "done" | "uncertain" | "failed" | "refused";

const initial: BlockListState = { users: [], loaded: false, saving: null, uncertain: null, error: null };

export function createBlockList(backend: Backend, scopeId: string) {
  const { commands } = backend;
  let state = initial;
  let revision: string | null = null;
  let stop: (() => void) | null = null;
  /** Block and Report waits for a block that was not confirmed: a Retry that confirms it sends the report. */
  let pendingReport: string | null = null;
  const listeners = new Set<() => void>();

  function set(change: Partial<BlockListState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  function install(snapshot: BlockListSnapshot) {
    if (!isNewerRevision(snapshot.revision, revision)) return;
    revision = snapshot.revision;
    set({ users: snapshot.users, loaded: true, ...(state.uncertain === null && { error: null }) });
  }

  function follow() {
    stop?.();
    revision = null;
    stop = followSubscription<BlockListSnapshot>(backend, (channel) => commands.openBlockedUsers(scopeId, channel), {
      onSnapshot: (snapshot, _subId, reopened) => {
        // Opened again, it starts its revisions again.
        if (reopened) revision = null;
        install(snapshot);
      },
      onUpdate: install,
      // The last list stays: somebody known to be blocked must not show meanwhile.
      onError: (error) => set({ loaded: false, error: userFacingError(error) }),
      onScopeClosed: () => set({ loaded: false }),
    });
  }

  const isBlocked = (accountIdHex: string) => {
    const id = accountIdHex.toLowerCase();
    return state.users.some(({ publicKey }) => publicKey.toLowerCase() === id);
  };

  /** For this person: refused until the list came, while another change publishes, and while another one is uncertain. */
  const canMutate = (accountIdHex: string) =>
    state.loaded &&
    state.saving === null &&
    (state.uncertain === null || state.uncertain.accountIdHex === accountIdHex.toLowerCase());

  async function setBlocked(blocked: boolean, accountIdHex: string): Promise<BlockResult> {
    const id = accountIdHex.toLowerCase();
    if (!canMutate(id)) return "refused";
    if (state.uncertain && state.uncertain.blocked !== blocked) return "refused";
    set({ saving: { accountIdHex: id, blocked } });
    try {
      await unwrap(blocked ? commands.blockUser(scopeId, id) : commands.unblockUser(scopeId, id));
      const before = revision;
      const confirmed = await unwrap(commands.getBlockedUsers(scopeId));
      // The subscription may have said more by now.
      set({ ...(revision === before && { users: confirmed }), saving: null, uncertain: null, error: null });
      return "done";
    } catch (error) {
      if (hasCode(error, "BlockPublicationUncertain")) {
        set({ saving: null, uncertain: { accountIdHex: id, blocked }, error: t("errors.block-uncertain") });
        return "uncertain";
      }
      set({ saving: null, error: userFacingError(error) });
      return "failed";
    }
  }

  /** Reports to the team, after a block that is confirmed. The block happened: a failed report is only said. */
  async function reportBlocked(accountIdHex: string) {
    try {
      const outcome = await unwrap(commands.submitModerationReport(scopeId, accountIdHex, "other", "", "blockAndReport"));
      toasts.success({ title: t("safety.report-submitted"), message: teamOutcome(outcome.acceptDisposition, t) });
    } catch (error) {
      toasts.error(presentError(t("safety.report-not-sent"), error));
    }
  }

  /**
   * Blocks, then, for Block and Report, reports to the team with `other`, no explanation and `blockAndReport`, once the block
   * is confirmed. A block that is not confirmed is said, as the screen it was started from may be gone.
   */
  async function block(accountIdHex: string, reporting: boolean) {
    const id = normalizedAccountId(accountIdHex);
    if (id === null) return;
    if (reporting) pendingReport = id;
    const result = await setBlocked(true, id);
    if (isBlocked(id)) {
      if (pendingReport === id) {
        pendingReport = null;
        await reportBlocked(id);
      }
      return;
    }
    // Only a Retry of the same block can still confirm it.
    if (result !== "uncertain") pendingReport = null;
    toasts.error({ title: t("safety.block-failed"), message: state.error ?? t("safety.try-again") });
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) follow();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
        // Followed again, it waits for the list again; what was known stays meanwhile.
        state = { ...state, loaded: false };
      };
    },
    isBlocked,
    canMutate,
    setBlocked,
    block,
    /** Unblocks, or blocks without a report. */
    change: (blocked: boolean, accountIdHex: string) =>
      blocked ? block(accountIdHex, false) : setBlocked(false, accountIdHex).then(() => {}),
    /** The uncertain change again, with the report it was waiting with; or the list read again. */
    async retry() {
      const { uncertain } = state;
      if (uncertain === null) {
        set({ error: null });
        follow();
        return;
      }
      if (uncertain.blocked && pendingReport === uncertain.accountIdHex) await block(uncertain.accountIdHex, true);
      else await setBlocked(uncertain.blocked, uncertain.accountIdHex);
    },
  };
}

export type BlockList = ReturnType<typeof createBlockList>;

const lists = new WeakMap<Backend, Map<string, BlockList>>();

/** The account scope's block list. Nothing is shared between scopes, so another account starts with nothing of this. */
export function blockListOf(backend: Backend, scopeId: string): BlockList {
  const ofBackend = lists.get(backend) ?? new Map<string, BlockList>();
  lists.set(backend, ofBackend);
  const known = ofBackend.get(scopeId) ?? createBlockList(backend, scopeId);
  ofBackend.set(scopeId, known);
  return known;
}

/** Follows the block list while the component is shown. */
export function useBlockList(scopeId: string): { list: BlockList; state: BlockListState } {
  const backend = useBackend();
  const list = useMemo(() => blockListOf(backend, scopeId), [backend, scopeId]);
  const state = useSyncExternalStore(list.subscribe, list.state);
  return { list, state };
}

/**
 * The keys of everybody the account blocked, in lower case, as BlockedUsersModel.blockedAccountIds: what the chat list
 * and a conversation leave out. The last list stays while it is read again.
 */
export function useBlockedAccountIds(scopeId: string): ReadonlySet<string> {
  const { users } = useBlockList(scopeId).state;
  return useMemo(() => new Set(users.map(({ publicKey }) => publicKey.toLowerCase())), [users]);
}

/** Whether there is a team to report to. Asked once for each screen; it is the build's. */
export function useTeamReporting(): boolean {
  const { commands } = useBackend();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let current = true;
    commands.moderationReportingAvailable().then(
      (answer) => current && setAvailable(answer.status === "ok" && answer.data),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, setAvailable]);
  return available;
}
