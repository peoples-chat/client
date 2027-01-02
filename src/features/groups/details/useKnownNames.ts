// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/ProfileStore.swift (knownDisplayName: what this device
// knows of somebody, and on a miss one refresh from the relays) as GroupMemberRow.swift
// (GroupMemberDetailsPresentation.displayName) asks it for a member the group's details name nothing for.
// The names of members the group's details have none for.
import { useMemo } from "react";
import type { PersonProfile } from "../../../backend/backend";
import { useProfiles } from "../../people/usePeople";

/** The name the core chose for them. */
export const knownNameOf = (person: PersonProfile) => person.displayName;

/**
 * A name for each of `accountIdsHex` that has one, by lowercase id: what this device knows, then what the core fetches
 * of those it knew nothing of, one after the other, as it comes.
 */
export function useKnownNames(accountIdsHex: readonly string[]): ReadonlyMap<string, string> {
  const people = useProfiles(accountIdsHex);
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const [id, person] of people) {
      const name = knownNameOf(person);
      if (name !== null) names.set(id, name);
    }
    return names;
  }, [people]);
}
