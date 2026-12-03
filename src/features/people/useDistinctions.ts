// SPDX-License-Identifier: AGPL-3.0-only
// Drawn after the design's board 5.2.6 (New chat, same name twice); White Noise shows a short key under every name instead
// (whitenoise-ios/Shared/IdentityPresentation.swift, subtitleNpub).
// What this device knows to tell two people of one name apart, for lists that are not the people picker: a group's
// members and the people a mention can name.
import { useCallback, useMemo } from "react";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { type Distinction, noDistinction } from "./identity";

/** By lowercase account id; nobody is known while the account's people load, or when they cannot be. */
export function useDistinctions(scopeId: string | null): (accountIdHex: string) => Distinction {
  const { commands } = useBackend();
  const load = useCallback(
    async () => (scopeId === null ? [] : unwrap(commands.knownPeople(scopeId))),
    [commands, scopeId],
  );
  const { state } = useLoad(load);
  const known = state.status === "ready" ? state.data : null;
  const byId = useMemo(
    () =>
      new Map(
        (known ?? []).map((person) => [
          person.accountIdHex.toLowerCase(),
          { address: person.profile?.nip05 ?? null, sharedChats: person.sharedChatCount },
        ]),
      ),
    [known],
  );
  return useCallback((accountIdHex: string) => byId.get(accountIdHex.toLowerCase()) ?? noDistinction, [byId]);
}
