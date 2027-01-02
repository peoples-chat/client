// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/ProfileViewModel.swift (resolve, reloadGroups),
// ProfileAddressVerificationModel.swift and ProfileFollowModel.swift
// What a profile screen knows of somebody.
import { useCallback, useEffect, useRef, useState } from "react";
import type { GroupsWithPerson, PersonProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { type Loadable, useLoad } from "../../backend/hooks";
import { followSubscription } from "../../backend/subscription";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";

/**
 * What this device knows, at once, and then what the relays have: the core asks them (`openPerson`). Fetching that fails
 * changes nothing; a reference that names nobody fails. Without one, it is loading.
 */
export function useProfile(memberRef: string | null): { state: Loadable<PersonProfile>; reload: () => void } {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([memberRef, attempt]);
  const [shown, setShown] = useState<{ key: string; state: Loadable<PersonProfile> }>();
  useEffect(() => {
    if (memberRef === null) return;
    const show = (person: PersonProfile) => setShown({ key, state: { status: "ready", data: person } });
    return followSubscription<PersonProfile>(backend, (channel) => backend.commands.openPerson(memberRef, channel), {
      onSnapshot: show,
      onUpdate: show,
      // What is shown stays; before anything is, the screen says why.
      onError: (error) =>
        setShown((before) =>
          before?.key === key && before.state.status === "ready" ? before : { key, state: { status: "failed", error } },
        ),
    });
  }, [backend, memberRef, key]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  return { state: shown?.key === key ? shown.state : { status: "loading" }, reload };
}

/**
 * The address the profile declares, as the core found it well-formed (`PersonProfile.address`), and whether its domain
 * says the same. Earned for each key and address anew.
 */
export function useDeclaredAddress(accountIdHex: string, address: string | null) {
  const { commands } = useBackend();
  const [verified, setVerified] = useState<string | null>(null);
  const key = `${accountIdHex}/${address ?? ""}`;
  useEffect(() => {
    if (address === null) return;
    let current = true;
    commands.verifyNip05(address, accountIdHex).then(
      (answer) => {
        if (current && answer.status === "ok" && answer.data === "verified") setVerified(key);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, accountIdHex, address, key]);
  return { address, verified: verified === key };
}

/** The chats with somebody. The last ones stay while they are read again, and when that fails. */
export function useGroupsWith(scopeId: string, memberRef: string) {
  const { commands } = useBackend();
  const load = useCallback(() => unwrap(commands.groupsWithPerson(scopeId, memberRef)), [commands, scopeId, memberRef]);
  const { state, reload } = useLoad(load);
  // Kept in state, adjusted while rendering as React allows: a render must not write a ref.
  const [last, setLast] = useState<{ load: typeof load; groups: GroupsWithPerson } | null>(null);
  if (state.status === "ready" && (last?.load !== load || last.groups !== state.data)) {
    setLast({ load, groups: state.data });
  }
  const groups = state.status === "ready" ? state.data : last?.load === load ? last.groups : null;
  return { state, reload, groups };
}

/**
 * `isFollowing` is null until it is known, and for one of this device's own accounts, which `own` says: the core
 * answers it (`followState`).
 */
export function useFollow(scopeId: string, accountIdHex: string) {
  const { commands } = useBackend();
  const load = useCallback(
    async () => unwrap(commands.followState(scopeId, accountIdHex)),
    [commands, scopeId, accountIdHex],
  );
  const { state, reload } = useLoad(load);
  const [updated, setUpdated] = useState<{ load: typeof load; isFollowing: boolean } | null>(null);
  const [updating, setUpdating] = useState(false);
  const running = useRef(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const loaded = state.status === "ready" ? state.data : null;
  const own = loaded === "own";
  const known = loaded === null || own ? null : loaded === "following";
  const isFollowing = updated?.load === load ? updated.isFollowing : known;

  const toggle = async () => {
    if (isFollowing === null || running.current) return;
    running.current = true;
    setUpdating(true);
    try {
      const change = isFollowing ? commands.unfollowUser : commands.followUser;
      const follows = await unwrap(change(scopeId, accountIdHex));
      if (shown.current) setUpdated({ load, isFollowing: follows.includes(accountIdHex.toLowerCase()) });
    } catch (error) {
      if (shown.current) toasts.error(presentError(t("profile.follow-failed"), error, t("profile.try-again")));
    } finally {
      running.current = false;
      if (shown.current) setUpdating(false);
    }
  };

  return {
    isFollowing,
    own,
    loading: state.status === "loading",
    failed: state.status === "failed",
    updating,
    toggle: () => void toggle(),
    reload,
  };
}
