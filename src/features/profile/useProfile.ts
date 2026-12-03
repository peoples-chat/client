// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/ProfileViewModel.swift (resolve, reloadGroups),
// ProfileAddressVerificationModel.swift and ProfileFollowModel.swift
// What a profile screen knows of somebody.
import { useCallback, useEffect, useRef, useState } from "react";
import type { GroupsWithPerson, PersonProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { type Loadable, useLoad } from "../../backend/hooks";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import { profileAddress } from "./rules";

/** What this device knows, at once, and then what the relays do. Fetching that fails changes nothing. */
export function useProfile(memberRef: string): { state: Loadable<PersonProfile>; reload: () => void } {
  const { commands } = useBackend();
  const load = useCallback(() => unwrap(commands.personProfile(memberRef)), [commands, memberRef]);
  const { state, reload } = useLoad(load);
  const [fetched, setFetched] = useState<{ memberRef: string; profile: PersonProfile } | null>(null);
  const known = state.status === "ready";
  useEffect(() => {
    if (!known) return;
    let current = true;
    commands.refreshProfile(memberRef).then(
      (answer) => {
        if (current && answer.status === "ok") setFetched({ memberRef, profile: answer.data });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, memberRef, known]);
  if (known && fetched?.memberRef === memberRef) return { state: { status: "ready", data: fetched.profile }, reload };
  return { state, reload };
}

/** The address the profile declares, and whether its domain says the same. Earned for each key and address anew. */
export function useDeclaredAddress(accountIdHex: string, declared: string | null | undefined) {
  const { commands } = useBackend();
  const address = profileAddress(declared);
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

/** `isFollowing` is null until it is known. `canFollow` is false for oneself and one's other accounts. */
export function useFollow(scopeId: string, accountIdHex: string, canFollow: boolean) {
  const { commands } = useBackend();
  const load = useCallback(
    async () => (canFollow ? unwrap(commands.isFollowing(scopeId, accountIdHex)) : null),
    [commands, scopeId, accountIdHex, canFollow],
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
  const isFollowing = updated?.load === load ? updated.isFollowing : loaded;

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
    loading: canFollow && state.status === "loading",
    failed: state.status === "failed",
    updating,
    toggle: () => void toggle(),
    reload,
  };
}
