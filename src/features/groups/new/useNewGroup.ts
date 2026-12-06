// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (the group's selection, and the
// guard of createGroup) and whitenoise-ios/whitenoise-ios/Recipients/MemberKeyPackagePrewarmer.swift
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Commands } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { toasts } from "../../../ui";
import { defaultTimerSeconds } from "../../chats/preferences";
import { usableName } from "../../people/identity";
import { type Person, useFetchedProfiles } from "../../people/usePeople";
import { createGroup, emptyDraft, type NewGroupDraft } from "./createGroup";
import { canCreate, isChosen, withMember, withoutMember } from "./rules";

const prewarmDelayMs = 250;

/** Looks the people up ahead of time, once for the same ones. Creating or inviting does not depend on it. */
export function usePrewarm(commands: Commands, scopeId: string) {
  const last = useRef<{ key: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cancel = useCallback(() => {
    if (last.current) clearTimeout(last.current.timer);
    last.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return (memberRefs: string[]) => {
    const key = [...new Set(memberRefs)].sort().join(" ");
    if (key === last.current?.key) return;
    cancel();
    if (key === "") return;
    const run = () => void commands.prewarmGroupMemberKeyPackages(scopeId, memberRefs).catch(() => {});
    last.current = { key, timer: setTimeout(run, prewarmDelayMs) };
  };
}

/** What a new group is to be, while New chat is open: going back to it and forth again loses nothing. */
export function useNewGroupDraft() {
  // The timer starts at the device's default for new chats (m-privacy), and can be changed here as before.
  const [draft, setDraft] = useState<NewGroupDraft>(() => ({ ...emptyDraft, retentionSeconds: defaultTimerSeconds() }));
  const change = useCallback((changed: Partial<NewGroupDraft>) => setDraft((before) => ({ ...before, ...changed })), []);
  const add = useCallback(
    (person: Person) => setDraft((before) => ({ ...before, members: withMember(before.members, person) })),
    [],
  );
  const remove = useCallback(
    (person: Person) => setDraft((before) => ({ ...before, members: withoutMember(before.members, person) })),
    [],
  );
  return { draft, change, add, remove };
}

export type NewGroupEditing = ReturnType<typeof useNewGroupDraft>;

const noKeys: string[] = [];

/** The draft with the people's names, and creating the group it describes. */
export function useNewGroup(scopeId: string, editing: NewGroupEditing, onCreated: (groupIdHex: string) => void) {
  const { commands } = useBackend();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** At once: a second press must not create a second group. */
  const running = useRef(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  // Somebody who was named by a key is chosen before there is a name for them.
  const unnamed = useMemo(
    () => editing.draft.members.flatMap(({ name, npub }) => (name === null ? [npub] : noKeys)),
    [editing.draft.members],
  );
  const fetched = useFetchedProfiles(unnamed);
  const draft = useMemo(
    (): NewGroupDraft => ({
      ...editing.draft,
      members: editing.draft.members.map((member) => {
        const known = fetched.get(member.accountIdHex);
        return {
          ...member,
          name: member.name ?? usableName(known?.displayName, known?.profile?.displayName, known?.profile?.name),
          pictureUrl: member.pictureUrl ?? known?.pictureUrl ?? null,
        };
      }),
    }),
    [editing.draft, fetched],
  );
  const prewarm = usePrewarm(commands, scopeId);

  const create = async () => {
    if (running.current || !canCreate({ members: draft.members.length, name: draft.name, creating: false })) return;
    running.current = true;
    setCreating(true);
    setError(null);
    const creation = await createGroup(commands, scopeId, draft);
    running.current = false;
    // The account was switched, or the screen is gone: the group is in its account's list.
    if (!current.current) return;
    setCreating(false);
    if (creation.type === "created") {
      onCreated(creation.groupIdHex);
      if (creation.notice) toasts.warning(creation.notice);
    } else if (creation.type === "failed") {
      setError(creation.error.message);
      toasts.error(creation.error);
    }
  };

  return {
    draft,
    change: editing.change,
    add: editing.add,
    remove: editing.remove,
    isChosen: (person: Person) => isChosen(draft.members, person),
    creating,
    /** Why the last attempt failed. */
    error,
    create: () => void create(),
    prewarm: () => prewarm(draft.members.map(({ memberRef }) => memberRef)),
  };
}

export type NewGroup = ReturnType<typeof useNewGroup>;
