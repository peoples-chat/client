// SPDX-License-Identifier: AGPL-3.0-only
// The radio of the active account, as core/crates/domain/src/api/radio.rs tells it: read on opening and again on each `radio`
// change of `openRadioChanges`. White Noise has no radio.
import { useCallback, useEffect, useState } from "react";
import { useActiveScopeId } from "../../app/context";
import type { RadioChange, RadioContactsView, RadioState } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { followSubscription } from "../../backend/subscription";

export interface RadioInfo {
  scopeId: string | null;
  state: RadioState | null;
  contacts: RadioContactsView | null;
  /** Why the last read failed; what was read before stays. */
  error: unknown;
}

/** The radio, its airtime and the contacts' radios, kept up to date while shown. */
export function useRadio(): RadioInfo {
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const [info, setInfo] = useState<RadioInfo>({ scopeId, state: null, contacts: null, error: null });

  useEffect(() => {
    if (scopeId === null) return;
    let current = true;
    let reads = 0;
    const read = async () => {
      const read = ++reads;
      try {
        const [state, contacts] = await Promise.all([
          unwrap(backend.commands.radioState(scopeId)),
          unwrap(backend.commands.radioContacts(scopeId)),
        ]);
        // Only the newest read counts.
        if (current && read === reads) setInfo({ scopeId, state, contacts, error: null });
      } catch (error) {
        if (current && read === reads) setInfo((last) => ({ ...last, scopeId, error }));
      }
    };
    const stop = followSubscription<RadioChange>(backend, (channel) => backend.commands.openRadioChanges(scopeId, channel), {
      onSnapshot: () => void read(),
      onUpdate: (change) => {
        if (change.kind === "radio") void read();
      },
      onError: (error) => setInfo((last) => ({ ...last, error })),
    });
    return () => {
      current = false;
      stop();
    };
  }, [backend, scopeId]);

  // What another account's scope read is not this one's.
  return info.scopeId === scopeId ? info : { scopeId, state: null, contacts: null, error: null };
}

/** Whether this device can pair a radio: the Radio row is shown only where it can. False until known. */
export function useCanPairRadio(): boolean {
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const { state } = useLoad(
    useCallback(
      async () => (scopeId === null ? false : (await unwrap(backend.commands.radioState(scopeId))).canPair),
      [backend, scopeId],
    ),
  );
  return state.status === "ready" && state.data;
}
