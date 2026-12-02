// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/ProfileStore.swift (knownDisplayName: what this device
// knows of somebody, and on a miss one refresh from the relays) as GroupMemberRow.swift
// (GroupMemberDetailsPresentation.displayName) asks it for a member the group's details name nothing for.
// The names of members the group's details have none for.
import { useEffect, useRef, useState } from "react";
import type { Commands, PersonProfile } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { usableName } from "../../people/identity";

export const knownNameOf = (person: PersonProfile) =>
  usableName(person.displayName, person.profile?.displayName, person.profile?.name);

async function lookUp(commands: Commands, accountIdHex: string): Promise<string | null> {
  const local = await commands.personProfile(accountIdHex);
  if (local.status === "ok") {
    const name = knownNameOf(local.data);
    if (name !== null) return name;
  }
  // Nothing on this device: the relays are asked once.
  const fetched = await commands.refreshProfile(accountIdHex);
  return fetched.status === "ok" ? knownNameOf(fetched.data) : null;
}

/**
 * Each of `accountIdsHex` is looked up once, one after the other, so that a large group does not ask the relays all at
 * once; what is found arrives as it comes, by lowercase id. A failed lookup is a miss.
 */
export function useKnownNames(accountIdsHex: readonly string[]): ReadonlyMap<string, string> {
  const { commands } = useBackend();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const asked = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = accountIdsHex.map((id) => id.toLowerCase()).join(",");
  useEffect(() => {
    for (const id of key === "" ? [] : key.split(",")) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      queue.current = queue.current.then(async () => {
        if (!mounted.current) return;
        const name = await lookUp(commands, id).catch(() => null);
        if (name !== null && mounted.current) setNames((current) => new Map(current).set(id, name));
      });
    }
  }, [commands, key]);
  return names;
}
